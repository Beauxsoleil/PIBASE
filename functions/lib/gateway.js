'use strict';
// PIBASE AI gateway core logic (provider-agnostic, unit-testable).
//
// Security invariants enforced here:
// - Owner-only: verified Firebase Auth + existing PIBASE access/{uid} role
//   check (role === 'owner', enabled === true, non-anonymous provider),
//   mirroring owner() in security/muse/firestore.rules. Assistant, kiosk,
//   reviewer, and SURVEY sync roles can never invoke the gateway.
// - The gateway NEVER reads applicant collections and never accepts
//   applicant data. It touches only its own aiGateway config/usage store.
// - No prompt or response content is logged or persisted. Usage records
//   hold counts and timestamps only.
// - No arbitrary URL forwarding: the live provider adapter has no
//   caller-supplied endpoint and, in this foundation release, no endpoint
//   at all (live requests are hard-disabled; see docs/genai-mil-ai.md).
// - No fallback to any commercial AI service.

const { getTopic, SYSTEM_PROMPT } = require('./boudreaux-demo');
const { ChatTransportError } = require('./compatible-chat');
const PROVIDER_NAME = 'GenAI.mil';

// Only models verified against authoritative provider documentation may be
// added here. As of this foundation release no GenAI.mil model identifier
// could be publicly verified, so the allowlist contains only the mock.
const MODEL_ALLOWLIST = Object.freeze(['mock']);

// Fixed, non-sensitive connection-test message. Never user-supplied.
const CONNECTION_TEST_MESSAGE = 'PIBASE AI gateway connection test. Reply with OK.';

// Capabilities are individually gated. Live fixed topics require a reviewed
// profile and successful separate live test; unrestricted generation stays off.
const CAPABILITIES = Object.freeze({
  connection_test: { implemented: true, description: 'Fixed-message connection test' },
  boudreaux_ai: { implemented: true, description: 'Boudreaux fixed-topic mock demonstration; no live AI' },
  boudreaux_live: { implemented: true, description: 'Separate authorized fixed-topic live replies' },
  recruiting_briefing: { implemented: false, description: 'Daily recruiting briefings' },
  mission_analysis: { implemented: false, description: 'Mission progress analysis' },
  statement_drafting: { implemented: false, description: 'Drafting applicant statements (requires separate PII authorization)' },
  regulation_assistance: { implemented: false, description: 'Recruiting regulation assistance' },
  activity_reports: { implemented: false, description: 'Weekly/monthly activity reports' },
  voice_workflows: { implemented: false, description: 'Voice-assisted workflows' },
});

const DEFAULT_CONFIG = Object.freeze({
  enabled: false,          // master enable; default OFF
  killSwitch: false,       // emergency stop; when true nothing runs
  model: 'mock',
  capabilities: {},        // capabilityId -> bool; absent means disabled
  limits: { perMinute: 10, perDay: 100, maxPromptChars: 4000 },
  lastTestAt: null,
  lastTestOk: null,
  lastLiveTestAt: null,
  lastLiveTestOk: null,
  usage: { totalRequests: 0, totalTests: 0, lastRequestAt: null },
});

class GatewayError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // maps to callable HttpsError codes in index.js
  }
}

// Sanitized error: never leak provider bodies, credentials, or internals.
function sanitizeError(err) {
  if (err instanceof GatewayError) return err;
  if (err instanceof ChatTransportError) return new GatewayError(err.code,err.message);
  return new GatewayError('internal', 'AI gateway request failed.');
}

function assertOwner(auth, access) {
  if (!auth || !auth.uid) {
    throw new GatewayError('unauthenticated', 'Sign-in required.');
  }
  const provider = auth.token && auth.token.firebase && auth.token.firebase.sign_in_provider;
  if (provider === 'anonymous') {
    throw new GatewayError('permission-denied', 'Owner access required.');
  }
  if (!access || access.enabled !== true || access.role !== 'owner') {
    throw new GatewayError('permission-denied', 'Owner access required.');
  }
}

function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const limits = { ...DEFAULT_CONFIG.limits, ...(c.limits || {}) };
  for (const k of Object.keys(limits)) {
    const n = Number(limits[k]);
    limits[k] = Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_CONFIG.limits[k];
  }
  limits.maxPromptChars = Math.min(limits.maxPromptChars, 20000);
  return {
    enabled: c.enabled === true,
    killSwitch: c.killSwitch === true,
    model: MODEL_ALLOWLIST.includes(c.model) ? c.model : 'mock',
    capabilities: c.capabilities && typeof c.capabilities === 'object' ? c.capabilities : {},
    limits,
    lastTestAt: typeof c.lastTestAt === 'string' ? c.lastTestAt : null,
    lastTestOk: typeof c.lastTestOk === 'boolean' ? c.lastTestOk : null,
    lastLiveTestAt: typeof c.lastLiveTestAt === 'string' ? c.lastLiveTestAt : null,
    lastLiveTestOk: typeof c.lastLiveTestOk === 'boolean' ? c.lastLiveTestOk : null,
    usage: {
      totalRequests: Number(c.usage && c.usage.totalRequests) || 0,
      totalTests: Number(c.usage && c.usage.totalTests) || 0,
      lastRequestAt: (c.usage && c.usage.lastRequestAt) || null,
    },
  };
}

function assertRunnable(config, capabilityId) {
  if (config.killSwitch) {
    throw new GatewayError('failed-precondition', 'AI gateway emergency kill switch is on.');
  }
  if (!config.enabled) {
    throw new GatewayError('failed-precondition', 'AI integration is disabled.');
  }
  const cap = CAPABILITIES[capabilityId];
  if (!cap) throw new GatewayError('invalid-argument', 'Unknown AI capability.');
  if (!cap.implemented) {
    throw new GatewayError('failed-precondition', 'This AI capability is not implemented yet.');
  }
  if (capabilityId !== 'connection_test' && config.capabilities[capabilityId] !== true) {
    throw new GatewayError('failed-precondition', 'This AI capability is not enabled.');
  }
}

function validatePrompt(prompt, config) {
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    throw new GatewayError('invalid-argument', 'Prompt must be a non-empty string.');
  }
  if (prompt.length > config.limits.maxPromptChars) {
    throw new GatewayError('invalid-argument', 'Prompt exceeds the configured size limit.');
  }
  return prompt;
}

// Mock provider: deterministic, no network, no credential use.
const mockProvider = {
  name: 'mock',
  async generate({ model }) {
    return { text: 'OK (mock provider — no live GenAI.mil request was made).', model, mock: true };
  },
};

// Live GenAI.mil adapter: intentionally unimplemented in this release.
// The endpoint, auth scheme, and model identifiers must come from the
// authorized GenAI.mil API portal documentation, and Firebase-hosted use
// must be confirmed permitted, before this adapter is completed in a
// separately reviewed change. It accepts no caller-supplied URL, so there
// is no SSRF surface, and it never falls back to a commercial service.
const genAiMilProvider = {
  name: PROVIDER_NAME,
  endpoint: null, // set only from verified portal documentation
  async generate() {
    throw new GatewayError(
      'failed-precondition',
      'Live GenAI.mil requests are disabled pending authorization and documentation verification.'
    );
  },
};

function selectProvider(config, liveEnabled) {
  if (config.model === 'mock' || !liveEnabled) return mockProvider;
  return genAiMilProvider;
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new GatewayError('deadline-exceeded', 'AI provider request timed out.')),
      ms
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// store interface (Firestore in production, in-memory in tests):
//   getAccess(uid) -> access doc data | null
//   getConfig() -> raw config | null
//   saveConfig(patch) -> void
//   consumeRate(uid, limits, nowMs) -> {allowed, retryAfterSeconds}
async function handleAction({ auth, data, store, liveEnabled = false, liveProvider = null, now = () => Date.now(), providerTimeoutMs = 20000 }) {
  try {
    if (!data || typeof data !== 'object' || typeof data.action !== 'string') {
      throw new GatewayError('invalid-argument', 'Missing action.');
    }
    // Reject unexpected fields outright (no URL, key, or applicant payloads).
    const allowedFields = {
      status: ['action'],
      setEnabled: ['action', 'enabled'],
      setKillSwitch: ['action', 'killSwitch'],
      setModel: ['action', 'model'],
      setCapability: ['action', 'capability', 'enabled'],
      testConnection: ['action'],
      boudreauxDemo: ['action', 'topic'],
      testLiveConnection: ['action'],
      boudreauxLive: ['action', 'topic'],
      generate: ['action', 'capability', 'prompt'],
    };
    const allowed = Object.prototype.hasOwnProperty.call(allowedFields, data.action) ? allowedFields[data.action] : null;
    if (!allowed) throw new GatewayError('invalid-argument', 'Unknown action.');
    for (const key of Object.keys(data)) {
      if (!allowed.includes(key)) {
        throw new GatewayError('invalid-argument', 'Unexpected request field.');
      }
    }

    const access = auth && auth.uid ? await store.getAccess(auth.uid) : null;
    assertOwner(auth, access);
    const config = normalizeConfig(await store.getConfig());

    const liveAvailable = liveEnabled === true && liveProvider?.available === true && typeof liveProvider.generate === 'function';
    function assertLive() {
      if (!liveAvailable) throw new GatewayError('failed-precondition','Live provider is not configured or authorized.');
      assertRunnable(config,'boudreaux_live');
    }
    const statusView = () => ({
      provider: PROVIDER_NAME,
      // The secret value is never read for status and never returned.
      configurationStatus: liveAvailable ? 'live-profile-configured' : liveEnabled
        ? 'mock-only-live-parameter-set-no-adapter'
        : 'mock-only-live-disabled',
      live: {available:liveAvailable, enabled:liveAvailable && config.enabled && !config.killSwitch && config.capabilities.boudreaux_live === true,
        lastTestOk:liveAvailable ? config.lastLiveTestOk : null, lastTestAt:liveAvailable ? config.lastLiveTestAt : null},
      connectionStatus: config.lastTestOk === null
        ? 'not-tested'
        : config.lastTestOk ? 'last-test-ok' : 'last-test-failed',
      lastSuccessfulTestAt: config.lastTestOk ? config.lastTestAt : null,
      enabled: config.enabled,
      killSwitch: config.killSwitch,
      model: config.model,
      modelAllowlist: [...MODEL_ALLOWLIST],
      capabilities: Object.fromEntries(
        Object.entries(CAPABILITIES).map(([id, c]) => [id, {
          implemented: c.implemented,
          enabled: id === 'connection_test' ? config.enabled : config.capabilities[id] === true,
          description: c.description,
        }])
      ),
      limits: config.limits,
      usage: config.usage,
    });

    switch (data.action) {
      case 'status':
        return statusView();

      case 'setEnabled': {
        if (typeof data.enabled !== 'boolean') {
          throw new GatewayError('invalid-argument', 'enabled must be a boolean.');
        }
        const patch={enabled:data.enabled};
        if (!data.enabled){patch.lastLiveTestOk=null;patch.lastLiveTestAt=null;config.lastLiveTestOk=null;config.lastLiveTestAt=null;}
        await store.saveConfig(patch);
        config.enabled = data.enabled;
        return statusView();
      }

      case 'setKillSwitch': {
        if (typeof data.killSwitch !== 'boolean') {
          throw new GatewayError('invalid-argument', 'killSwitch must be a boolean.');
        }
        const patch={killSwitch:data.killSwitch};
        if (data.killSwitch){patch.lastLiveTestOk=null;patch.lastLiveTestAt=null;config.lastLiveTestOk=null;config.lastLiveTestAt=null;}
        await store.saveConfig(patch);
        config.killSwitch = data.killSwitch;
        return statusView();
      }

      case 'setModel': {
        if (!MODEL_ALLOWLIST.includes(data.model)) {
          throw new GatewayError('invalid-argument', 'Model is not on the verified allowlist.');
        }
        await store.saveConfig({ model: data.model });
        config.model = data.model;
        return statusView();
      }

      case 'setCapability': {
        if (!Object.prototype.hasOwnProperty.call(CAPABILITIES, data.capability) || typeof data.enabled !== 'boolean') {
          throw new GatewayError('invalid-argument', 'Unknown capability or enabled flag.');
        }
        if (data.enabled && !CAPABILITIES[data.capability].implemented) {
          throw new GatewayError('failed-precondition', 'Capability is not implemented yet.');
        }
        if (data.enabled && data.capability === 'boudreaux_live' && !liveAvailable) {
          throw new GatewayError('failed-precondition','Live provider is not configured or authorized.');
        }
        const capabilities = { ...config.capabilities, [data.capability]: data.enabled };
        const patch = {capabilities};
        if(data.capability === 'boudreaux_live'){
          patch.lastLiveTestOk=null;patch.lastLiveTestAt=null;
          config.lastLiveTestOk=null;config.lastLiveTestAt=null;
        }
        await store.saveConfig(patch);
        config.capabilities = capabilities;
        return statusView();
      }

      case 'testConnection': {
        assertRunnable(config, 'connection_test');
        const rate = await store.consumeRate(auth.uid, config.limits, now());
        if (!rate.allowed) {
          throw new GatewayError('resource-exhausted', 'AI gateway rate limit reached. Try again later.');
        }
        const provider = mockProvider;
        let ok = false;
        try {
          await withTimeout(
            provider.generate({ model: config.model, prompt: CONNECTION_TEST_MESSAGE }),
            providerTimeoutMs
          );
          ok = true;
        } catch (err) {
          await store.saveConfig({
            lastTestAt: new Date(now()).toISOString(),
            lastTestOk: false,
          });
          throw sanitizeError(err);
        }
        const usage = {
          totalRequests: config.usage.totalRequests + 1,
          totalTests: config.usage.totalTests + 1,
          lastRequestAt: new Date(now()).toISOString(),
        };
        await store.saveConfig({
          lastTestAt: new Date(now()).toISOString(),
          lastTestOk: ok,
          usage,
        });
        config.lastTestAt = new Date(now()).toISOString();
        config.lastTestOk = ok;
        config.usage = usage;
        return { ...statusView(), test: { ok, mock: provider === mockProvider } };
      }

      case 'boudreauxDemo': {
        assertRunnable(config, 'boudreaux_ai');
        const topic = getTopic(data.topic);
        if (!topic) throw new GatewayError('invalid-argument', 'Unknown demo topic.');
        // Deliberately does not select a provider, so a future live adapter
        // cannot silently turn these demo interactions into outbound requests.
        const rate = await store.consumeRate(auth.uid, config.limits, now());
        if (!rate.allowed) {
          throw new GatewayError('resource-exhausted', 'AI gateway rate limit reached. Try again later.');
        }

        const usage = {
          totalRequests: config.usage.totalRequests + 1,
          totalTests: config.usage.totalTests,
          lastRequestAt: new Date(now()).toISOString(),
        };
        await store.saveConfig({ usage });
        // Response text is returned to the owner only; never logged/stored.
        return { text: topic.reply, model: 'mock', mock: true };
      }

      case 'testLiveConnection':
      case 'boudreauxLive': {
        assertLive();
        const testing = data.action === 'testLiveConnection';
        const topic = testing ? null : getTopic(data.topic);
        if (!testing && !topic) throw new GatewayError('invalid-argument','Unknown live topic.');
        if (!testing && config.lastLiveTestOk !== true) {
          throw new GatewayError('failed-precondition','Test the live connection first.');
        }
        const rate = await store.consumeRate(auth.uid, config.limits, now());
        if (!rate.allowed) throw new GatewayError('resource-exhausted','AI gateway rate limit reached. Try again later.');
        // Both messages are server-authored. No caller text or local pipeline
        // data can reach the generic transport. Remote replies are plain text.
        let result;
        try {
          result = await liveProvider.generate({
            system: testing ? 'Reply with OK to the synthetic connectivity test.' : SYSTEM_PROMPT,
            prompt: testing ? CONNECTION_TEST_MESSAGE : topic.prompt
          });
          if (result?.mock !== false || typeof result.text !== 'string' || !result.text.trim()) {
            throw new GatewayError('unavailable','Live provider returned an unexpected reply.');
          }
        } catch (err) {
          if (testing) await store.saveConfig({lastLiveTestOk:false,lastLiveTestAt:new Date(now()).toISOString()});
          throw sanitizeError(err);
        }
        const usage = {totalRequests:config.usage.totalRequests+1,
          totalTests:config.usage.totalTests+(testing?1:0),lastRequestAt:new Date(now()).toISOString()};
        if (testing) {
          config.lastLiveTestOk=true;config.lastLiveTestAt=new Date(now()).toISOString();config.usage=usage;
          await store.saveConfig({lastLiveTestOk:true,lastLiveTestAt:config.lastLiveTestAt,usage});
          return {...statusView(),test:{ok:true,mock:false}};
        }
        await store.saveConfig({usage});
        return {text:result.text,model:result.model,mock:false};
      }

      case 'generate':
        // Free-form data is not authorized by this foundation, even under
        // the connection-test capability. Use fixed-message testConnection.
        throw new GatewayError('failed-precondition', 'Free-form AI generation is disabled.');

      default:
        throw new GatewayError('invalid-argument', 'Unknown action.');
    }
  } catch (err) {
    throw sanitizeError(err);
  }
}

module.exports = {
  PROVIDER_NAME,
  MODEL_ALLOWLIST,
  CONNECTION_TEST_MESSAGE,
  CAPABILITIES,
  DEFAULT_CONFIG,
  GatewayError,
  sanitizeError,
  assertOwner,
  normalizeConfig,
  assertRunnable,
  validatePrompt,
  mockProvider,
  genAiMilProvider,
  selectProvider,
  withTimeout,
  handleAction,
};
