'use strict';

// Deployment configuration only; no actual endpoint, header name, model ID or
// credential is published here. Do not accept client or Firestore destinations.
//
// Owner confirmed 2026-12-21 the exact endpoint host AND path for his key's
// environment and that Firebase project pi-base-a3a09 may call it for fixed,
// non-sensitive topics only. The model and profile JSON stay in Secret
// Manager; only this host/path pin is in code. No wildcards, no subdomains
// beyond the pinned host, no alternate paths.
const APPROVED_HOST = 'api.genai.mil';
const APPROVED_PATH = '/v1/chat/completions';

function isValidPin(pin) {
  return Boolean(pin) &&
    typeof pin.host === 'string' &&
    /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(pin.host) &&
    typeof pin.path === 'string' &&
    pin.path.startsWith('/') && pin.path.length > 1 &&
    !/[?#\s]/.test(pin.path);
}

// The pin argument exists only so synthetic tests can exercise the exact-match
// logic; production callers must use the default server-side pins above.
function readLiveProfile(raw, pin = {host: APPROVED_HOST, path: APPROVED_PATH}) {
  if (!isValidPin(pin)) return null;
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try {
    const profile = JSON.parse(raw);
    if (!profile || Array.isArray(profile) || typeof profile !== 'object' ||
        profile.approved !== true || typeof profile.endpoint !== 'string' ||
        typeof profile.revision !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(profile.revision)) return null;
    const url = new URL(profile.endpoint);
    // Raw authority must be exactly the pinned host: URL parsing normalizes
    // away an explicit :443, so compare the unparsed authority as well.
    const authority = /^https:\/\/([^/?#]+)/.exec(profile.endpoint)?.[1];
    if (authority !== pin.host ||
        url.hostname !== pin.host || url.pathname !== pin.path ||
        url.protocol !== 'https:' ||
        url.username || url.password || url.port || url.search || url.hash) return null;
    const allowed = new Set(['approved','endpoint','model','auth','authHeader',
      'maxOutputTokens','tokenField','allowFreeform','revision']);
    if (Object.keys(profile).some(k => !allowed.has(k))) return null;
    // Only explicit boolean approval can enable free-form capabilities.
    return Object.freeze({...profile, allowFreeform: profile.allowFreeform === true});
  } catch { return null; }
}

module.exports = {readLiveProfile, APPROVED_HOST, APPROVED_PATH};
