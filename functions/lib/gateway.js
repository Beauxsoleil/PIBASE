'use strict';
// PIBASE AI gateway core logic (provider-agnostic, unit-testable).
//
// Security invariants enforced here:
// - Owner-only: verified Firebase Auth + existing PIBASE access/{uid} role
//   check (role === 'owner', enabled === true, non-anonymous provider),
//   mirroring owner() in security/muse/firestore.rules. Assistant, kiosk,
//   reviewer, and SURVEY sync roles can never invoke the gateway.
// - No applicant collection reads. Reviewed Tracker requests are isolated
//   from ordinary chat and independently capability-gated.
//   Input checks are not a complete protected-information classifier.
// - No prompt or response content is logged or persisted. Usage records
//   hold counts and timestamps only.
// - No arbitrary URL forwarding: the live provider adapter is pinned to a
//   separately reviewed server-side secret profile and host.
// - No fallback to any commercial AI service.

const vision = require('./lead-card-vision');
const { reviewedTurn } = require('./tracker-context');
const reviewedActions = new Map([
  ['chatMetrics','chat_metrics'], ['askRedacted','applicant_redacted'], ['askIdentifiable','applicant_identifiable']
]);
const { aggregatePrompt } = require('./aggregate-metrics');
const { getTopic, SYSTEM_PROMPT } = require('./boudreaux-demo');
const { ChatTransportError } = require('./compatible-chat');
const { validateConversation } = require('./freeform-chat');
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
  lead_card_vision: { implemented:true, description:'Send a reviewed lead card photo to GenAI.mil' },
  aggregate_metrics: { implemented: true, description: 'Owner-confirmed operational counts only' },
  chat_metrics: { implemented:true, description:'Chat with reviewed aggregate metrics' },
  applicant_redacted: { implemented:true, description:'Ask about one redacted applicant' },
  applicant_identifiable: { implemented:true, description:'Send identifiable applicant data to STARK' },
  boudreaux_chat: { implemented: true, description: 'General conversation only with separate non-sensitive free-form approval' },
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

class VisionFailure extends GatewayError {}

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
    lastLiveTestRevision: typeof c.lastLiveTestRevision==='string'?c.lastLiveTestRevision:null,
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
  const visionStart=data?.action==='leadCardVision'?now():null;
  const buckets={};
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
      leadCardVision: ['action','image','confirmed'],
      aggregateMetrics: ['action', 'metrics'],
      ...Object.fromEntries([...reviewedActions.keys()].map(action=>[action,['action','question','context','confirmed']])),
      boudreauxChat: ['action','message','history','confirmPublic'],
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
    const freeformAvailable=liveAvailable && liveProvider.freeformAllowed===true;
    const revision=liveProvider?.revision||null;
    const currentTest=()=>liveAvailable && config.lastLiveTestRevision===revision;
    function assertLive() {
      if (!liveAvailable) throw new GatewayError('failed-precondition','Live provider is not configured or authorized.');
      assertRunnable(config,'boudreaux_live');
    }
    function assertVisionReady() {
      assertLive();
      if (!freeformAvailable || !revision || !currentTest() || config.lastLiveTestOk!==true)
        throw new GatewayError('failed-precondition','Approve free-form access and test the current live profile first.');
    }
    const statusView = () => ({
      provider: PROVIDER_NAME,
      // The secret value is never read for status and never returned.
      configurationStatus: liveAvailable ? 'live-profile-configured' : liveEnabled
        ? 'mock-only-live-parameter-set-no-adapter'
        : 'mock-only-live-disabled',
      live: {available:liveAvailable, enabled:liveAvailable && config.enabled && !config.killSwitch && config.capabilities.boudreaux_live === true,
        lastTestOk:currentTest() ? config.lastLiveTestOk : null, lastTestAt:currentTest() ? config.lastLiveTestAt : null,
        freeformAvailable, freeformEnabled:freeformAvailable && config.enabled && !config.killSwitch && config.capabilities.boudreaux_live===true && config.capabilities.boudreaux_chat===true},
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
        if (typeof data.capability !== 'string' || !Object.prototype.hasOwnProperty.call(CAPABILITIES, data.capability) || typeof data.enabled !== 'boolean') {
          throw new GatewayError('invalid-argument', 'Unknown capability or enabled flag.');
        }
        if (data.enabled && !CAPABILITIES[data.capability].implemented) {
          throw new GatewayError('failed-precondition', 'Capability is not implemented yet.');
        }
        if (data.enabled && ['boudreaux_live', 'aggregate_metrics'].includes(data.capability) && !liveAvailable) {
          throw new GatewayError('failed-precondition','Live provider is not configured or authorized.');
        }
        if(data.enabled && ['boudreaux_chat',...reviewedActions.values()].includes(data.capability) && !freeformAvailable) {
          throw new GatewayError('failed-precondition','Free-form chat data scope is not configured or approved.');
        }
        if(data.enabled && data.capability==='lead_card_vision') assertVisionReady();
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

      case 'leadCardVision': {
        assertVisionReady();
        assertRunnable(config,'lead_card_vision');
        const image=data.confirmed===true && vision.prepareImage(data.image,buckets);
        if(!image)
          throw new GatewayError('invalid-argument','Confirm a supported JPEG photo.');
        validatePrompt(vision.system+vision.prompt,config);
        const rate=await store.consumeRate(auth.uid,config.limits,now());
        if(!rate.allowed) throw new GatewayError('resource-exhausted','AI gateway rate limit reached.');
        let result;
        try {
          result=await liveProvider.generate({system:vision.system,prompt:vision.prompt,image});
        } catch (err) {
          // Only explicit timeout signals are meaningful outside our transport.
          const timeout=err?.code==='deadline-exceeded' || err?.name==='AbortError' || err?.name==='TimeoutError';
          result={errorClass:timeout?'provider_timeout':'unknown'};
        }
        const {fields,errorClass}=vision.classify(result);
        const ended=now(),timestamp=new Date(ended).toISOString();
        // A null on success clears the prior failure class under Firestore merge.
        const lastVision={capability:'lead_card_vision',timestamp,ok:!!fields,errorClass:errorClass??null};
        await store.saveConfig({
          lastVision,
          usage:{totalRequests:config.usage.totalRequests+1,lastRequestAt:timestamp}
        });
        if(fields)return fields;
        const failure=new VisionFailure('unavailable','Unable to read the card.');
        failure.details=vision.diagnostic(errorClass,ended-visionStart,buckets,result);
        throw failure;
      }

      case 'testLiveConnection':
      case 'boudreauxLive':
      case 'chatMetrics':
      case 'askRedacted':
      case 'askIdentifiable':
      case 'aggregateMetrics':
      case 'boudreauxChat': {
        assertLive();
        const capability=reviewedActions.get(data.action);
        let reviewed;
        if (capability) {
          if (!freeformAvailable) throw new GatewayError('failed-precondition','Free-form access is disabled.');
          assertRunnable(config,capability);
          if (capability==='chat_metrics') {
            assertRunnable(config,'boudreaux_chat');
            assertRunnable(config,'aggregate_metrics');
          }
          reviewed=reviewedTurn(data);
          if (!reviewed || reviewed.system.length + reviewed.prompt.length > Math.min(4000, config.limits.maxPromptChars))
            throw new GatewayError('invalid-argument','Invalid or oversized reviewed request.');
        }
        const testing = data.action === 'testLiveConnection';
        const chatting = data.action === 'boudreauxChat';
        const aggregate = data.action === 'aggregateMetrics';
        let metricsPrompt;
        if (aggregate) {
          assertRunnable(config, 'aggregate_metrics');
          metricsPrompt = aggregatePrompt(data.metrics);
          if (!metricsPrompt) throw new GatewayError('invalid-argument', 'Invalid operational counts.');
          validatePrompt(metricsPrompt, config);
        }
        const topic = testing || chatting || aggregate || reviewed ? null : getTopic(data.topic);
        let conversation=null;
        if(chatting){
          if(!freeformAvailable)throw new GatewayError('failed-precondition','Free-form chat data scope is not configured or approved.');
          assertRunnable(config,'boudreaux_chat');
          conversation=validateConversation(data);
          if(!conversation || conversation.prompt.length+conversation.history.reduce((n,m)=>n+m.content.length,0)>config.limits.maxPromptChars)throw new GatewayError('invalid-argument','Use only non-sensitive chat text within the size limits; remove identifiers and confirm the data scope.');
        }
        else if(!testing && !aggregate && !reviewed && !topic)throw new GatewayError('invalid-argument','Unknown live topic.');
        if (!testing && (!currentTest() || config.lastLiveTestOk !== true)) {
          throw new GatewayError('failed-precondition','Test the live connection first.');
        }
        const rate = await store.consumeRate(auth.uid, config.limits, now());
        if (!rate.allowed) throw new GatewayError('resource-exhausted','AI gateway rate limit reached. Try again later.');
        // Test and topics use server-authored messages. Separately approved
        // conversation receives only manually entered, bounded chat text.
        // Audit only attempts reaching the provider, including failed attempts.
        const auditReviewed = ok => {
          const timestamp = new Date(now()).toISOString();
          return store.saveConfig({
            [capability ? 'lastReviewed' : 'lastAggregate']: { capability: capability || 'aggregate_metrics', timestamp, ok },
            usage: { totalRequests: config.usage.totalRequests + 1, lastRequestAt: timestamp }
          });
        };
        let result;
        try {
          result = await liveProvider.generate(reviewed || {
            system: aggregate ? 'Interpret aggregate recruiting workload and mission progress only. Be concise.' :
              testing ? 'Reply with OK to the synthetic connectivity test.' : SYSTEM_PROMPT,
            prompt: aggregate ? metricsPrompt : testing ? CONNECTION_TEST_MESSAGE : chatting ? conversation.prompt : topic.prompt,
            ...(chatting?{history:conversation.history}:{})
          });
          if (result?.mock !== false || typeof result.text !== 'string' || !result.text.trim()) {
            throw new GatewayError('unavailable','Live provider returned an unexpected reply.');
          }
        } catch (err) {
          if (aggregate || reviewed) await auditReviewed(false);
          if (testing) await store.saveConfig({lastLiveTestOk:false,lastLiveTestAt:new Date(now()).toISOString(),lastLiveTestRevision:revision});
          throw sanitizeError(err);
        }
        const usage = {totalRequests:config.usage.totalRequests+1,
          totalTests:config.usage.totalTests+(testing?1:0),lastRequestAt:new Date(now()).toISOString()};
        if (testing) {
          config.lastLiveTestOk=true;config.lastLiveTestAt=new Date(now()).toISOString();config.lastLiveTestRevision=revision;config.usage=usage;
          await store.saveConfig({lastLiveTestOk:true,lastLiveTestAt:config.lastLiveTestAt,lastLiveTestRevision:revision,usage});
          return {...statusView(),test:{ok:true,mock:false}};
        }
        if (aggregate || reviewed) await auditReviewed(true);
        else await store.saveConfig({usage});
        // Do not return private profile metadata (including model ID) to clients.
        return {text:result.text,model:'live',mock:false,truncated:result.truncated===true};
      }

      case 'generate':
        // Free-form data is not authorized by this foundation, even under
        // the connection-test capability. Use fixed-message testConnection.
        throw new GatewayError('failed-precondition', 'Free-form AI generation is disabled.');

      default:
        throw new GatewayError('invalid-argument', 'Unknown action.');
    }
  } catch (err) {
    if(visionStart!==null && !(err instanceof VisionFailure)){
      const code=err instanceof GatewayError?err.code:'internal';
      const kind=code==='resource-exhausted'?'rate_limited':
        code==='invalid-argument'?'image_invalid':
        ['permission-denied','unauthenticated','failed-precondition'].includes(code)?'capability_disabled':'unknown';
      const failure=new VisionFailure(code,'Unable to read the card.');
      failure.details=vision.diagnostic(kind,now()-visionStart,buckets);
      throw failure;
    }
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
  VisionFailure,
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
