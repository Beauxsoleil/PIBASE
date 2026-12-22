'use strict';
// PIBASE AI gateway — second-generation callable Cloud Function.
//
// Live GenAI.mil requests are disabled by default and require a reviewed
// private deployment profile, authorized use, owner controls and a separate
// successful live test. See docs/compatible-live-chat.md.
//
// The API key lives only in Google Cloud Secret Manager, declared with
// defineSecret() and bound to this function alone. It is never read in
// mock mode, never returned to clients, and never logged. Prompt and
// response content are never logged either; only action outcomes and
// counts are recorded (see lib/gateway.js, lib/store.js).

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret, defineBoolean } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { handleAction, GatewayError, VisionFailure } = require('./lib/gateway');
const { diagnostic } = require('./lib/lead-card-vision');
const { createFirestoreStore } = require('./lib/store');
const { createCompatibleChat } = require('./lib/compatible-chat');
const { readLiveProfile } = require('./lib/live-profile');

initializeApp();

// Secret declaration only — the value is entered by the owner directly in
// Secret Manager / the Firebase CLI prompt, never in this repository.
const GENAI_MIL_API_KEY = defineSecret('GENAI_MIL_API_KEY');
// Separate private deployment metadata; set to {} for a mock-only deployment.
const GENAI_MIL_PROFILE = defineSecret('GENAI_MIL_PROFILE');

// Deployment-time gates (non-secret parameters, set in functions/.env at
// deploy time; defaults keep everything off).
const GENAI_MIL_LIVE_ENABLED = defineBoolean('GENAI_MIL_LIVE_ENABLED', { default: false });
const AI_GATEWAY_KILL_SWITCH = defineBoolean('AI_GATEWAY_KILL_SWITCH', { default: false });

exports.aiGateway = onCall(
  {
    region: 'us-central1',
    secrets: [GENAI_MIL_API_KEY, GENAI_MIL_PROFILE],
    // Allow the 60s vision deadline plus preflight and outcome recording.
    timeoutSeconds: 90,
    memory: '256MiB',
    maxInstances: 2,
    concurrency: 10,
    // Dedicated least-privilege service account (owner creates it before
    // first deploy; see docs/genai-mil-ai.md). It needs only Firestore
    // access to the gateway's own documents and secretAccessor on the
    // GENAI_MIL_API_KEY secret — not the default compute account's
    // project-wide editor role.
    serviceAccount: 'pibase-ai-gateway@pi-base-a3a09.iam.gserviceaccount.com',
    // App Check is not yet configured for the PIBASE web app; enabling
    // enforcement now would block the owner UI. Turn this on only after
    // App Check is registered and verified (docs/genai-mil-ai.md).
    enforceAppCheck: false,
  },
  async (request) => {
    const isVision=request.data?.action==='leadCardVision';
    const started=Date.now();
    try {
      if (AI_GATEWAY_KILL_SWITCH.value()) {
        throw new GatewayError('failed-precondition', 'AI gateway emergency kill switch is on.');
      }
      const store = createFirestoreStore(getFirestore());
      const liveEnabled = GENAI_MIL_LIVE_ENABLED.value();
      // Profile is intentionally not even read when deployed in mock mode.
      let approvedLiveProfile=null;
      if(liveEnabled){try{approvedLiveProfile=readLiveProfile(GENAI_MIL_PROFILE.value());}catch{}}
      return await handleAction({
        auth: request.auth || null,
        data: request.data,
        store,
        liveEnabled,
        liveProvider: createCompatibleChat({profile: approvedLiveProfile, readSecret: () => GENAI_MIL_API_KEY.value()}),
      });
    } catch (err) {
      if(isVision){
        const code=err instanceof GatewayError?err.code:'internal';
        const details=err instanceof VisionFailure ? err.details :
          diagnostic(code==='failed-precondition'?'capability_disabled':'unknown',Date.now()-started);
        throw new HttpsError(code,'Unable to read the card.',details);
      }
      if (err instanceof GatewayError) {
        throw new HttpsError(err.code, err.message);
      }
      // Sanitized: no internals, provider bodies, or credentials leak.
      throw new HttpsError('internal', 'AI gateway request failed.');
    }
  }
);
