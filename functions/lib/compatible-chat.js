'use strict';

// Generic public Chat Completions-shaped transport. This module contains NO
// military-specific host, path, credential, model ID, or private API detail.
// Only a reviewed server-owned deployment profile may select a destination.
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_REPLY_CHARS = 16000;
const MAX_PROMPT_CHARS = 4000;
const REQUEST_TIMEOUT = 15000;

class ChatTransportError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function fail(code, message) { return new ChatTransportError(code, message); }

function validateProfile(profile) {
  if (!profile || profile.approved !== true ||
      typeof profile.endpoint !== 'string' ||
      typeof profile.model !== 'string' ||
      !/^[a-zA-Z0-9._:/-]{1,120}$/.test(profile.model) ||
      !['bearer','api-key'].includes(profile.auth) ||
      (profile.auth === 'api-key' && (typeof profile.authHeader!=='string'||!/^(?:authorization|api-key|x-api-key|x-[a-z0-9-]{1,40}-api-key)$/i.test(profile.authHeader))) ||
      (profile.auth === 'bearer' && profile.authHeader && (typeof profile.authHeader!=='string'||profile.authHeader.toLowerCase() !== 'authorization')) ||
      (profile.tokenField && !['max_tokens','max_completion_tokens'].includes(profile.tokenField)) ||
      !Number.isSafeInteger(profile.maxOutputTokens) ||
      profile.maxOutputTokens < 1 || profile.maxOutputTokens > 8192) return null;
  try {
    const url = new URL(profile.endpoint);
    // No userinfo, IP literals, localhost, custom ports, queries, or redirects.
    // HTTPS origin and exact route are pinned by the reviewed profile, not
    // request payloads or Firestore. Network egress/DNS policy must be reviewed.
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.port || url.search || url.hash || url.pathname === '/' ||
        !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(url.hostname) ||
        url.hostname.endsWith('.localhost') || url.hostname.endsWith('.local') ||
        url.hostname.endsWith('.internal')) return null;
    return Object.freeze({endpoint:url.href, model:profile.model,
      maxOutputTokens:profile.maxOutputTokens, auth:profile.auth,
      authHeader:profile.auth==='bearer'?'Authorization':profile.authHeader,
      tokenField:profile.tokenField||'max_tokens',freeformAllowed:profile.allowFreeform===true,revision:profile.revision||null});
  } catch { return null; }
}

async function boundedJson(response) {
  const size = Number(response.headers?.get('content-length'));
  if (Number.isFinite(size) && size > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(()=>{});
    throw fail('resource-exhausted', 'AI provider response exceeded the size limit.');
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    throw fail('unavailable', 'AI provider returned an unexpected response.');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(()=>{});
        throw fail('resource-exhausted', 'AI provider response exceeded the size limit.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw fail('unavailable', 'AI provider returned an unexpected response.'); }
}

function statusError(status) {
  if (status === 401 || status === 403) return fail('permission-denied', 'AI provider rejected the configured credential or scope.');
  if (status === 429) return fail('resource-exhausted', 'AI provider quota reached. Please try again later.');
  if (status === 400 || status === 404) return fail('failed-precondition', 'AI provider rejected the configured request or model.');
  return fail('unavailable', 'AI provider is unavailable.');
}

function createCompatibleChat({profile, readSecret, transport = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT} = {}) {
  const checked = validateProfile(profile);
  const available = Boolean(checked && typeof readSecret === 'function' && typeof transport === 'function');
  async function generate({system, prompt, history=[], image} = {}) {
    // No secret retrieval or network until the reviewed profile is present.
    if (!available) throw fail('failed-precondition', 'Live provider is not configured.');
    if (image!==undefined && (!checked.freeformAllowed || !Array.isArray(history) || history.length || typeof image!=='string'))
      throw fail('invalid-argument','Invalid vision request.');
    const content=image===undefined ? prompt : [
      {type:'text',text:prompt}, {type:'image_url',image_url:{url:image}}
    ];
    if (typeof system !== 'string' || typeof prompt !== 'string' || !system.trim() ||
        !prompt.trim() || !Array.isArray(history) || history.length>6 || (history.length>0&&!checked.freeformAllowed) ||
        history.some((m,i)=>!m||typeof m.content!=='string'||m.role!==(i%2===0?'user':'assistant')) ||
        history.length%2!==0 || system.length + prompt.length + history.reduce((n,m)=>n+m.content.length,0) > MAX_PROMPT_CHARS) {
      throw fail('invalid-argument', 'AI request exceeds the permitted limits.');
    }
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), Math.min(REQUEST_TIMEOUT, Math.max(1,timeoutMs)));
    try {
      const key = readSecret();
      if (typeof key !== 'string' || !key || /[\r\n]/.test(key)) {
        throw fail('failed-precondition', 'Live provider credential is not configured.');
      }
      const response = await transport(checked.endpoint, {
        method: 'POST', redirect: 'error', cache: 'no-store',
        signal: abort.signal,
        headers: {'Content-Type':'application/json','Accept':'application/json',[checked.authHeader]:checked.auth==='bearer'?'Bearer '+key:key},
        body: JSON.stringify({model:checked.model,messages:[
          {role:'system',content:system},...history.map(m=>({role:m.role,content:m.content})),{role:'user',content}
        ],stream:false,[checked.tokenField]:checked.maxOutputTokens})
      });
      if (!response.ok) {
        await response.body?.cancel().catch(()=>{});
        throw statusError(response.status);
      }
      const body = await boundedJson(response);
      const choice = body?.choices?.[0];
      const reply = choice?.message?.content;
      // Text only. Ignore/deny any tools or actions. No model output is executed.
      if (typeof reply !== 'string' || !reply.trim() || reply.length > MAX_REPLY_CHARS ||
          choice?.message?.tool_calls?.length || choice?.message?.function_call) {
        throw fail('unavailable', 'AI provider returned an unsupported reply.');
      }
      // Sanitized truncation flag only; finish_reason/content are never logged.
      return {text:reply,model:checked.model,mock:false,truncated:choice?.finish_reason==='length'};
    } catch (err) {
      if (abort.signal.aborted) throw fail('deadline-exceeded', 'AI provider request timed out.');
      if (err instanceof ChatTransportError) throw err;
      throw fail('unavailable', 'AI provider request failed.');
    } finally { clearTimeout(timer); }
  }
  return Object.freeze({available,freeformAllowed:available && checked.freeformAllowed,revision:available?checked.revision:null,generate});
}

module.exports = {createCompatibleChat,validateProfile,ChatTransportError,MAX_RESPONSE_BYTES};
