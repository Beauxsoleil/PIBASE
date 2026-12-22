# Boudreaux: approved deployment configuration and live chat

The owner reports that the military provider administrator has authorized
the Firebase-hosted credential usage. The deployment maintainer must use
the authorized environment and verify the actual API contract and permitted
data scope before enabling this code. No actual provider credential,
nonpublic endpoint path, model ID, or restricted documentation is committed
to this public repository. The generic transport is based on publicly
documented Chat Completions-shaped conventions:
https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create

## Implementation

- The key remains the existing GENAI_MIL_API_KEY Firebase secret.
- GENAI_MIL_PROFILE is a separate **private** JSON secret for the approved
  deployment metadata. The function only reads it if the deployment's
  GENAI_MIL_LIVE_ENABLED flag is true. A missing, empty, invalid or unapproved
  profile fails closed. Only the exact server-pinned host AND exact
  server-pinned path (`APPROVED_HOST`/`APPROVED_PATH` in
  `functions/lib/live-profile.js`) may receive the key, using HTTPS without
  redirects or caller-supplied URLs, models, or auth headers. The owner
  confirmed 2026-12-21 the exact endpoint host/path pinned in code and that
  Firebase project pi-base-a3a09 may call it for fixed, non-sensitive topics
  only. The model and profile JSON remain only in Secret Manager.
- Compatible transport supports bearer authentication or a verified API-key
  header, bounded non-streaming text, output limits, a real abort signal,
  sanitized errors, and no provider fallback. Confirm the contract matches
  the selected provider and model; the transport is verified only by the owner-run Test live connection; a mock pass does not count.
- The mock and live connection tests are independent. Master enable,
  live capability enable, verified owner, deployment flag, profile validity,
  and successful test of the current revision are needed for live routes.
  Disabling or emergency stop invalidates readiness. Update the private
  revision whenever profile or key changes to force a new test.
- General conversation is an additional, separately approved capability.
  It sends only a manually entered message and at most three recent complete
  turns (total 3,000 characters; max 1,400 per message), after confirmation
  of non-sensitive content. No app context, applicant records, notes,
  mission statistics, file uploads, tools or database writes are attached.
  Obvious-identifier checks are defense in depth, NOT a reliable PII/CUI
  detector. Only enable if administrator permits free-form, non-sensitive
  text from this host. No protected information may be entered.
- Transcript is session-memory only; no prompt or response logging or
  storage. Fixed topics remain independent. The old generate route is
  still disabled. No kiosk/iPad/SURVEY or Firestore rule changes.
- Unit tests use synthetic responses only; no real provider requests made.
  Current cumulative usage counts remain nontransactional (rate counters
  are transactional); review before higher-volume usage.

## Reviewed Tracker questions

The fixed-topic approval above does not establish provider authorization for
identifiable records. Verify permitted data categories and retention before
enabling each mode. All three settings default off. Each requires the owner,
live topics, a passing current-revision live test and a free-form profile.

- Chat with metrics additionally requires General chat and aggregate metrics.
  Select Include metrics per message to preview a standalone turn. The
  existing integer schema applies, including omission of unavailable groups.
- Redacted uses one saved record. It classifies the first action verb locally.
  Unknown verbs become other. Offsets are local calendar days. Missing dates
  are null. Phone saves stamp stageEnteredAt on creation and stage transitions.
  No backfill or inference from unrelated edits. A redacted combination can
  still identify someone in a small pipeline.
- Identifiable mode offers individual unchecked fields from one saved record
  and its latest loaded note. Free text can itself include sensitive details
  or third parties. Check the complete preview before confirming. Only send
  content within the authorized scope. Questions have a 1,400-character
  limit. Record questions including JSON are capped at 3,500 UTF-8 bytes.
  Notes are capped at 1,000 characters and action text at 300. Oversized
  requests are rejected, never silently shortened.

The dialog shows the serialized user message. The gateway constructs the
system instructions separately. Reviewed turns have no history and never
enter the ordinary chat transcript. Confirmation is a UI safeguard, not
cryptographic proof of a human click. No capability adds collection reads.
Disable individual settings or use the existing emergency stop to suspend.

## Private setup (authorized maintainer only)

1. Verify the full actual Request URL (not the documentation page) and an
   allowed model ID, exact authentication scheme/header, output-token field,
   network requirements and permitted scope in the official portal. Do not
   guess values from a sample. If the authorized service is on a different
   host or uses a different protocol, separately review the adapter rather
   than permitting arbitrary destinations or bypassing network restrictions.
2. Set the separate JSON secret using the Firebase CLI **in the authorized
   environment**, after verifying the Firebase project:

       firebase functions:secrets:set GENAI_MIL_PROFILE

   For mock-only deployment enter exactly {}. For approved live deployment
   enter a compact JSON object including the following fields. These are
   placeholders, NOT the actual endpoints or model IDs:

       {"approved":true,"revision":"v1","endpoint":"https://REPLACE_WITH_CONFIRMED_HOST/REPLACE_WITH_CONFIRMED_PATH","model":"REPLACE_WITH_APPROVED_MODEL_ID","auth":"bearer","tokenField":"max_tokens","maxOutputTokens":2048,"allowFreeform":false}

   If the approved API contract instead requires a raw API-key header,
   use auth "api-key" and authHeader set to the verified name (e.g. x-api-key
   only if the official contract specifies it). If the model expects
   max_completion_tokens rather than max_tokens, choose that field.
   The existing API key is NOT part of this JSON. No actual profile values,
   credentials, command outputs containing them, or private documents
   should be committed or shared in public PR comments.
3. Leave allowFreeform false unless approved for the intended scope.
   Only the JSON boolean true permits free-form routes. Change revision whenever
   rotating the key or modifying profile/scope. maxOutputTokens must be
   an integer 1-8192; reasoning models may spend part of the budget before
   visible text, so 2048 or more is recommended. A provider finish_reason
   of length surfaces only as a sanitized truncated flag in the UI.
4. Grant the existing dedicated gateway service account Secret Manager
   secretAccessor on only the two required secrets; do not broaden project
   or Firestore permissions. Ensure authorized egress and provider retention
   policy. Bind the private profile at deployment; do not enable live access
   merely through client-side controls.
5. After owner review and merge, set the existing deployment boolean
   GENAI_MIL_LIVE_ENABLED=true in approved local deployment configuration
   (never commit the environment file) and deploy only the reviewed function:

       firebase deploy --only functions:aiGateway

   For mock-only deployment keep the flag false and provide {} in the
   profile secret. A new deployment is necessary to take up secret revisions.
6. On the owner phone: open AI Integration settings, enable AI, enable live
   topics, and use Test live connection (NOT the mock Test connection
   button). Stop if the real test fails, keep live topics unavailable, and
   investigate through approved channels. General Chat stays off. Once the
   live test succeeds, select Live topics from the Boudreaux Chat tab. Use
   only fixed, non-sensitive topics.
7. Verify role denial, rate limits, timeout, mode labels, settings, phone
   layout/keyboard behavior, all CI and credential scans. Never enter
   applicant information or military-sensitive data in general chat.

## Verification

Run npm --prefix functions test, node --test tests/boudreaux.test.cjs and
node scripts/ai-credential-scan.mjs. All tests use synthetic fixtures.
