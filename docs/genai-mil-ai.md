# PIBASE AI integration (GenAI.mil) — secure foundation

Status: **foundation only. Mock provider. Live GenAI.mil requests are
hard-disabled.** Nothing in this change merges, deploys, or enables
production AI requests by itself. Owner review and the authorization
checklist below are required first.

## What was built

- `functions/index.js` — second-generation callable Cloud Function
  `aiGateway` (region `us-central1`, 30s timeout, 256MiB, max 2 instances).
  Declares `defineSecret('GENAI_MIL_API_KEY')`, bound to this function only.
- `functions/lib/gateway.js` — provider-agnostic core: owner authorization,
  capability registry, model allowlist, rate/size limits, kill switch,
  sanitized errors, mock provider, and an intentionally unimplemented live
  GenAI.mil adapter (no endpoint, no fetch, no commercial fallback).
- `functions/lib/store.js` — Firestore store touching only `access/{uid}`
  (role read), `aiGateway/config`, and `aiGatewayRate/{uid}` counters.
  **It never reads applicant, kiosk, SURVEY, or settings data.**
- `ai-settings.js` — owner-only "AI integration" section inside the
  existing mission/settings card on `index.html`. Hidden until the gateway
  confirms the signed-in user is the owner. Shows provider, configuration
  and connection status, last successful test, selected model,
  enable/disable, emergency stop, fixed-message connection test, and usage
  counts. The API key is never requested, displayed, or returned.
- `functions/test/gateway.test.js` — unit/static tests (mock responses,
  unauthorized roles, rate limit, kill switch, size limit, timeout,
  credential-leak and no-applicant-access static checks).
- `scripts/ai-credential-scan.mjs` — repo scan for credential-shaped
  strings in AI-related files.

No Firestore security rules were changed. Clients have no rule granting
access to `aiGateway*` collections, so config/usage are reachable only
through the gateway. Mobile editor, Pi kiosk, legacy iPad, and SURVEY
integration are untouched (one additive script tag in `index.html`;
`ai-settings.js` is deliberately not in the service-worker app shell, so
nothing AI-related is cached on device).

## Authorization model

Every gateway action requires verified Firebase Auth plus the existing
PIBASE access document: `access/{uid}.enabled === true`,
`role === 'owner'`, and a non-anonymous sign-in provider — mirroring
`owner()` in `security/muse/firestore.rules`. Assistant, kiosk, reviewer,
and SURVEY `sync` roles are rejected server-side. The Admin SDK bypasses
security rules, which is why this check runs before any store access.

## GenAI.mil verification result (Dec 16, 2026)

Public authoritative documentation was **not** sufficient to enable live
requests:

- GenAI.mil is the DoD/DoW enterprise GenAI platform (CDAO), CAC-authenticated
  on the DoD nonclassified network, accredited at IL5 for CUI; public
  guidance states PII/PHI/classified are not approved (e.g. MARADMIN
  018/26, Jan 2026, which also described API access as a future capability).
- No public authoritative source found documents the API endpoint,
  authentication scheme, model identifiers, or terms permitting a
  personally managed Firebase (commercial cloud) function outside the
  IL5/CAC boundary to hold and use a GenAI.mil API key. Community write-ups
  indicate the endpoint and code samples live inside the CAC-authenticated
  API portal and that component-level proxy/data policies apply.
- Therefore: **do not assume Gemini API compatibility, do not guess an
  endpoint or model name, and do not enable live requests** until the
  checklist below is satisfied with documentation from the authorized
  portal and, as applicable, component/command approval.

### Authorization verification checklist (owner)

1. In the GenAI.mil API portal (CAC), capture the official API
   documentation: endpoint, auth header scheme, model identifiers, rate
   limits, data-handling terms, and any session/re-auth requirements.
2. Confirm in writing (portal terms, help desk `osw.genai@mail.mil`, or
   component guidance) that hosting the key in Google Cloud Secret Manager
   and calling from Firebase Cloud Functions is permitted for this use.
3. Confirm what data categories may be sent. Default PIBASE policy until
   separately authorized: **no PII, medical, legal, applicant notes, or
   CUI** through the gateway, ever.
4. Record the verification (date, source, approver) in this file, then
   complete the live adapter in a separately reviewed PR: fixed verified
   endpoint constant, verified model IDs added to `MODEL_ALLOWLIST`,
   auth header from the secret, response parsing, and tests.
5. Only then set `GENAI_MIL_LIVE_ENABLED=true` at deploy time and enable
   the integration in the owner settings UI.

## Billing finding (read before deploying)

Cloud Functions for Firebase require the **Blaze (pay-as-you-go)** plan;
the Spark plan cannot deploy functions or make outbound requests to
non-Google services. Blaze includes a monthly no-cost allowance (2M
invocations, 400k GB-seconds, 200k CPU-seconds) and Secret Manager
includes 6 active secret versions / 10k access operations monthly at no
cost, so expected cost at PIBASE scale is ~$0 — but a billing account and
card must be attached, and there is no hard spending cap. **Set a budget
alert immediately after upgrading.** Whether `pi-base-a3a09` is already on
Blaze must be confirmed by the owner in the Firebase console; this change
does not upgrade or provision anything.

## Owner setup (only after review; none of this was run)

Prerequisites: Firebase CLI signed in as the project owner, project
`pi-base-a3a09`, Blaze plan confirmed, budget alert set.

1. Create the dedicated least-privilege service account (no project-wide
   editor role):

   ```bash
   gcloud iam service-accounts create pibase-ai-gateway \
     --project pi-base-a3a09 \
     --display-name "PIBASE AI gateway"
   # Firestore access for the gateway's own documents:
   gcloud projects add-iam-policy-binding pi-base-a3a09 \
     --member serviceAccount:pibase-ai-gateway@pi-base-a3a09.iam.gserviceaccount.com \
     --role roles/datastore.user
   ```

   Note: `roles/datastore.user` is project-wide for Firestore. Firestore
   IAM cannot scope to individual collections; the gateway code is the
   enforcement boundary, which is why it is owner-gated, capability-gated,
   and reviewed. Do not grant additional roles.

2. Enter the API key directly into Secret Manager (prompted, never in
   chat, git, or a file):

   ```bash
   firebase functions:secrets:set GENAI_MIL_API_KEY --project pi-base-a3a09
   ```

   Then grant only this service account access to only this secret:

   ```bash
   gcloud secrets add-iam-policy-binding GENAI_MIL_API_KEY \
     --project pi-base-a3a09 \
     --member serviceAccount:pibase-ai-gateway@pi-base-a3a09.iam.gserviceaccount.com \
     --role roles/secretmanager.secretAccessor
   ```

3. Install function dependencies and run tests locally:

   ```bash
   cd functions && npm install && npm test
   ```

4. Deploy **only** the gateway function (not rules, not hosting):

   ```bash
   firebase deploy --only functions:aiGateway --project pi-base-a3a09
   ```

   The integration still defaults to disabled + mock after deploy. Enable
   it in the owner settings UI only to run the mock connection test.

5. Optional hardening before any live use: register the web app with
   Firebase App Check, verify tokens flow, then set
   `enforceAppCheck: true` in `functions/index.js` and redeploy.

## Rotating the key

```bash
firebase functions:secrets:set GENAI_MIL_API_KEY --project pi-base-a3a09
firebase deploy --only functions:aiGateway --project pi-base-a3a09
```

Setting a new secret version requires redeploying functions that use it.
Then destroy the old version in Google Cloud Console → Secret Manager,
and revoke the old key in the GenAI.mil API portal.

## Disabling / emergency stop

Fastest first:

1. Owner settings UI → **Emergency stop** (kill switch in
   `aiGateway/config`), or **Disable AI**.
2. Deployment parameter: set `AI_GATEWAY_KILL_SWITCH=true` in
   `functions/.env` and redeploy the function.
3. Nuclear: delete the function
   (`firebase functions:delete aiGateway --region us-central1`) and/or
   disable the secret version in Secret Manager. PIBASE core, kiosk, and
   SURVEY do not depend on this function.

## Future capabilities (registered, not implemented)

`boudreaux_ai`, `recruiting_briefing`, `mission_analysis`,
`statement_drafting`, `regulation_assistance`, `activity_reports`, and
`voice_workflows` exist in the capability registry with
`implemented: false`; they cannot be enabled or invoked. Each future
capability needs its own authorization decision (especially anything
touching applicant data), implementation, tests, and explicit enablement.
