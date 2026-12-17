# Boudreaux: dormant compatible chat transport

This is a generic Chat Completions-shaped transport based on publicly
documented request/response conventions (public reference:
https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create).
It is **not** a verified integration with any particular military provider.
No nonpublic endpoint, military model ID, or provider-specific specification
is included in this public repository. No real API request has been made.

## What the branch implements

- Production profile is intentionally null (functions/lib/live-profile.js).
  The transport is unavailable and never accesses the secret with this profile.
  The existing deployment flag and both app enable and independent capability
  gates must also allow live operation.
- Generic HTTPS, non-streaming, text-only requests; a server-owned exact URL,
  model, credential mechanism and output cap; redirect refusal; bounded
  response bytes and text; real abort signal; error sanitization; no fallbacks.
  The generic module currently supports the standard Bearer mechanism and
  max_tokens field. Confirm those conventions for the approved service before
  use; providers may differ. Review network egress/DNS policy and retention.
- Firebase server reads the existing secret only lazily at generation time,
  never for status or mock requests. No new collection, IAM, or rule changes.
- Distinct owner-only live test and fixed-topic routes. The existing mock
  test and topic routes always remain mock. A successful independent live
  test is required for fixed topics; disabling the integration/capability
  or emergency stop invalidates that readiness.
- Chat pane allows explicit choice of mock or live fixed topics only if
  a live profile is approved, enabled and tested. No free-form user input,
  conversation history, applicant records or mission statistics are sent.
  Responses are rendered as plain text; no tools or database actions.
- The generate route continues to reject arbitrary caller prompts. The general
  transport can be reused after an approved free-form data flow is reviewed.
  A key being active or an authorized workstation seeing the documentation
  does not establish authorization for public-cloud use.
- PWA static cache version v48. Legacy iPad, kiosk, SURVEY, and Firestore
  rules unchanged.

## Before live operation

1. Have the military system owner/security authority confirm in writing
   that the proposed hosting, API key handling, network path, provider
   retention and intended data categories are authorized. If this Firebase
   project is not authorized, use the approved environment instead. Do
   not move credentials, controlled documentation or protected data into
   public repositories or consumer collaboration services.
2. Within an approved environment, have an authorized maintainer verify
   the actual provider API contract and complete the server-owned profile.
   Do not publish nonpublic configuration or documentation. Leave the
   public branch's profile null. Match headers/schema and IAM/egress
   requirements to the verified contract; the generic transport cannot
   establish that contract itself.
3. Review tests, runtime deployment, secret binding and service account.
   The existing cumulative usage counters are nontransactional; review
   before production load. Deploy only with owner approval.
4. If all requirements are satisfied, enable the deployment gate, then the
   master and live-topic capability switches. Run the independent live
   connection test with its fixed synthetic message. Only if it succeeds
   will the live topic mode become available. On failure, remain disabled
   and investigate through approved channels; do not bypass restrictions.
5. Separately review scope and design for unrestricted chat. No free-form
   input or real applicant/mission context may be enabled by this branch.

The generic transport tests use only injected synthetic responses and a
reserved invalid hostname; they perform no network requests. Run
npm --prefix functions test, node --test tests/boudreaux.test.cjs, and
node scripts/ai-credential-scan.mjs. Run the complete existing CI and real
phone checks before merge or deployment.
