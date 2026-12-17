'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  handleAction, GatewayError, MODEL_ALLOWLIST, CAPABILITIES,
} = require('../lib/gateway');
const { createMemoryStore } = require('../lib/store');

const ownerAuth = { uid: 'owner1', token: { firebase: { sign_in_provider: 'password' } } };
const accessFor = (role, enabled = true) => ({ [role + '1']: { role, enabled } });
const ownerStore = (config = null) => createMemoryStore({
  access: { owner1: { role: 'owner', enabled: true } },
  config,
});
const call = (store, data, auth = ownerAuth, extra = {}) =>
  handleAction({ auth, data, store, ...extra });

test('unauthenticated callers are rejected', async () => {
  await assert.rejects(call(ownerStore(), { action: 'status' }, null),
    (e) => e.code === 'unauthenticated');
});

test('assistant, kiosk, reviewer, and sync roles cannot invoke the gateway', async () => {
  for (const role of ['assistant', 'kiosk', 'reviewer', 'sync']) {
    const store = createMemoryStore({ access: accessFor(role) });
    const auth = { uid: role + '1', token: { firebase: { sign_in_provider: 'password' } } };
    await assert.rejects(call(store, { action: 'status' }, auth),
      (e) => e.code === 'permission-denied', role);
    await assert.rejects(call(store, { action: 'testConnection' }, auth),
      (e) => e.code === 'permission-denied', role);
  }
});

test('anonymous and disabled owners are rejected', async () => {
  const anon = { uid: 'owner1', token: { firebase: { sign_in_provider: 'anonymous' } } };
  await assert.rejects(call(ownerStore(), { action: 'status' }, anon),
    (e) => e.code === 'permission-denied');
  const disabled = createMemoryStore({ access: { owner1: { role: 'owner', enabled: false } } });
  await assert.rejects(call(disabled, { action: 'status' }),
    (e) => e.code === 'permission-denied');
});

test('status defaults: disabled, mock model, no key material returned', async () => {
  const s = await call(ownerStore(), { action: 'status' });
  assert.equal(s.provider, 'GenAI.mil');
  assert.equal(s.enabled, false);
  assert.equal(s.killSwitch, false);
  assert.equal(s.model, 'mock');
  assert.equal(s.configurationStatus, 'mock-only-live-disabled');
  assert.equal(s.connectionStatus, 'not-tested');
  assert.deepEqual(s.modelAllowlist, [...MODEL_ALLOWLIST]);
  assert.ok(!JSON.stringify(s).match(/api[_-]?key|secret/i));
});

test('connection test requires enable, then succeeds against mock and records usage', async () => {
  const store = ownerStore();
  await assert.rejects(call(store, { action: 'testConnection' }),
    (e) => e.code === 'failed-precondition');
  await call(store, { action: 'setEnabled', enabled: true });
  const r = await call(store, { action: 'testConnection' });
  assert.equal(r.test.ok, true);
  assert.equal(r.test.mock, true);
  assert.equal(r.connectionStatus, 'last-test-ok');
  assert.ok(r.lastSuccessfulTestAt);
  assert.equal(r.usage.totalTests, 1);
  assert.equal(r.usage.totalRequests, 1);
});

test('kill switch blocks test and generate even when enabled', async () => {
  const store = ownerStore({ enabled: true, killSwitch: true });
  await assert.rejects(call(store, { action: 'testConnection' }),
    (e) => e.code === 'failed-precondition' && /kill switch/i.test(e.message));
  await call(store, { action: 'setKillSwitch', killSwitch: false });
  const r = await call(store, { action: 'testConnection' });
  assert.equal(r.test.ok, true);
});

test('rate limit blocks after the per-minute cap', async () => {
  const store = ownerStore({ enabled: true, limits: { perMinute: 2, perDay: 100, maxPromptChars: 100 } });
  const now = () => 1700000000000;
  await call(store, { action: 'testConnection' }, ownerAuth, { now });
  await call(store, { action: 'testConnection' }, ownerAuth, { now });
  await assert.rejects(call(store, { action: 'testConnection' }, ownerAuth, { now }),
    (e) => e.code === 'resource-exhausted');
});

test('unexpected fields (url, apiKey, applicant data) are rejected', async () => {
  const store = ownerStore({ enabled: true });
  for (const data of [
    { action: 'testConnection', url: 'https://example.invalid' },
    { action: 'status', apiKey: 'nope' },
    { action: 'generate', capability: 'connection_test', prompt: 'hi', applicantId: 'x' },
  ]) {
    await assert.rejects(call(store, data), (e) => e.code === 'invalid-argument');
  }
});

test('model allowlist: only verified models selectable', async () => {
  const store = ownerStore();
  await assert.rejects(call(store, { action: 'setModel', model: 'gemini-2.5-pro' }),
    (e) => e.code === 'invalid-argument');
  const s = await call(store, { action: 'setModel', model: 'mock' });
  assert.equal(s.model, 'mock');
});

test('future capabilities are registered, unimplemented, and cannot be enabled', async () => {
  const store = ownerStore({ enabled: true });
  for (const id of ['recruiting_briefing', 'mission_analysis',
    'statement_drafting', 'regulation_assistance', 'activity_reports', 'voice_workflows']) {
    assert.equal(CAPABILITIES[id].implemented, false, id);
    await assert.rejects(call(store, { action: 'setCapability', capability: id, enabled: true }),
      (e) => e.code === 'failed-precondition', id);
    await assert.rejects(
      call(store, { action: 'generate', capability: id, prompt: 'hello' }),
      (e) => e.code === 'failed-precondition', id);
  }
});

test('free-form generation is disabled, including under connection_test', async () => {
  const store=ownerStore({enabled:true,capabilities:{boudreaux_ai:true}});
  for(const capability of ['connection_test','boudreaux_ai']){
    await assert.rejects(call(store,{action:'generate',capability,prompt:'synthetic private detail'}),
      e=>e.code==='failed-precondition');
  }
  assert.ok(!JSON.stringify(store.state).includes('synthetic private detail'));
});

test('demo is independently gated, rate-limited, and always mock', async () => {
  const store=ownerStore({enabled:true,limits:{perMinute:2,perDay:100,maxPromptChars:100}});
  const req={action:'boudreauxDemo',topic:'plan_week'};
  await assert.rejects(call(store,req),e=>e.code==='failed-precondition');
  await call(store,{action:'setCapability',capability:'boudreaux_ai',enabled:true});
  const now=()=>1700000000000;
  const result=await call(store,req,ownerAuth,{now,liveEnabled:true});
  assert.equal(result.mock,true);
  assert.equal(result.model,'mock');
  assert.match(result.text,/plan the week/i);
  assert.ok(!JSON.stringify(store.state).includes(result.text));
  assert.ok(!JSON.stringify(store.state).includes('plan_week'));
  await call(store,{action:'boudreauxDemo',topic:'regulations'},ownerAuth,{now});
  await assert.rejects(call(store,req,ownerAuth,{now}),e=>e.code==='resource-exhausted');
  await call(store,{action:'setKillSwitch',killSwitch:true});
  await assert.rejects(call(store,req),e=>e.code==='failed-precondition');
});

test('demo rejects arbitrary topics, fields and non-owners', async () => {
  const store=ownerStore({enabled:true,capabilities:{boudreaux_ai:true}});
  for(const topic of ['synthetic private detail','__proto__','constructor',null,{}]){
    await assert.rejects(call(store,{action:'boudreauxDemo',topic}),e=>e.code==='invalid-argument');
  }
  await assert.rejects(call(store,{action:'boudreauxDemo',topic:'plan_week',applicant:{name:'SYNTHETIC'}}),
    e=>e.code==='invalid-argument'&&!e.message.includes('applicant'));
  for(const role of ['assistant','kiosk','reviewer','sync']){
    await assert.rejects(call(createMemoryStore({access:accessFor(role)}),
      {action:'boudreauxDemo',topic:'plan_week'},{uid:role+'1',token:{firebase:{sign_in_provider:'password'}}}),
      e=>e.code==='permission-denied');
  }
});

test('provider timeout surfaces as sanitized deadline-exceeded', async () => {
  const { withTimeout } = require('../lib/gateway');
  await assert.rejects(withTimeout(new Promise(() => {}), 10),
    (e) => e instanceof GatewayError && e.code === 'deadline-exceeded');
});

test('live adapter refuses and has no endpoint (no SSRF surface)', async () => {
  const { genAiMilProvider } = require('../lib/gateway');
  assert.equal(genAiMilProvider.endpoint, null);
  await assert.rejects(genAiMilProvider.generate({ model: 'x', prompt: 'y' }),
    (e) => e.code === 'failed-precondition');
});

test('static checks: no credential material, no applicant access, no logging of content', () => {
  const root = path.join(__dirname, '..');
  const sources = ['index.js', 'lib/gateway.js', 'lib/store.js', 'lib/boudreaux-demo.js', 'lib/compatible-chat.js', 'lib/live-profile.js', 'lib/freeform-chat.js']
    .map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
  // Secret is declared, never assigned a literal value.
  assert.match(sources, /defineSecret\('GENAI_MIL_API_KEY'\)/);
  assert.ok(!/GENAI_MIL_API_KEY\s*=\s*['"][^'"]+['"]/.test(sources.replace("defineSecret('GENAI_MIL_API_KEY')", '')));
  assert.ok(!/AIza[0-9A-Za-z_-]{10,}/.test(sources), 'no Google API key literal');
  assert.ok(!/sk-[0-9A-Za-z]{10,}/.test(sources), 'no commercial API key literal');
  // Gateway never touches applicant/kiosk/SURVEY collections.
  for (const coll of ['applicants', 'kioskApplicants', 'surveyLeadImports', 'settings']) {
    assert.ok(!new RegExp(`collection\\('${coll}'\\)`).test(sources), coll);
  }
  // No console logging at all in gateway code (nothing to leak content).
  assert.ok(!/console\.(log|info|warn|error)/.test(sources));
  // No direct fetch invocation in gateway; transport is injected and live profile empty.
  assert.ok(!/\bfetch\s*\(/.test(sources));
});
