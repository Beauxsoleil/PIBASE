# Boudreaux 3 — local intelligence and mock AI demo

This change builds a mobile companion on top of the existing PIBASE gateway
foundation. It does **not** activate live GenAI.mil, prove a live connection,
or authorize transfer of any protected data. The checked-in gateway has only
the mock model and the live adapter has no endpoint. An API key installed in
Secret Manager is not by itself a live API integration.

## Shipped in this branch

- Existing sprite companion and preference controls preserved.
- Owner-verified Chat tab with four fixed demo topics, session-memory-only
  transcript, copy, regenerate/retry, clear, and a thinking pose.
- Settings toggle for the independently gated Boudreaux demo. Both the
  master enable and capability enable must be on; the kill switch blocks
  demo requests. Every callable request is authenticated server-side.
- The callable payload is exactly an action and allowlisted topic ID. The
  gateway returns deterministic mock text even if the deployment's live
  parameter is set. It rejects arbitrary text generation, including via
  the connection-test capability. No new collection reads are required.
- Local daily briefing: overdue, due today, upcoming next actions, active
  records, missing next action/date, records stale for 30 days, five priority
  next actions, saved current-month confirmed enlistments and goal, and
  current stage distribution. The existing calendar is a shortcut, not a
  fabricated count. Counts reflect locally loaded records; historical
  conversions and stage durations need reliable historical events.
- Blank document templates and public source links in Actions. These are
  templates and directories, not AI-generated statements or regulatory
  determinations. Date-stamped publications should be checked for supersession.
- Clear owner Chat state on logout or disabled capability. No AI transcript
  storage, no applicant data transfer, no live AI call, no kiosk/iPad changes.
- PWA static local-helper cache version bumped to v47; AI callable bridge
  and settings are not added to the app shell.
- Automated gateway/local briefing tests and credential scan added to CI.

## Review and test

From the repo root:

    node --test tests/boudreaux.test.cjs
    npm --prefix functions test
    node scripts/ai-credential-scan.mjs

Run all existing CI, iPad, kiosk, Firestore-rules and PWA checks before
merging. Test the phone UI while signed into a staging account using
synthetic fixtures. Confirm the old companion preferences, corner, restore,
calendar navigation and priority applicant links still work. Check that
other roles cannot use the Chat tab or the callable. Test offline and
kill-switch behaviors, and confirm no active endpoint accepts free-form
prompt text.

For the mock demo after review and an approved gateway deployment, the owner
opens the AI integration settings, enables AI and enables Boudreaux demo.
A connection test in this release is a mock test, not proof of a live
GenAI.mil connection. Disable both toggles when not needed.

## Muse handoff — remaining work, not part of this branch

1. Compare the deployed Cloud Function and configuration with the repository.
   A configured key is not evidence that the live adapter is implemented.
   Do not access, reveal, log, or copy the secret. If the deployed code
   differs, preserve it while reconciling the branch.
2. Obtain the official provider endpoint, auth format, supported model
   identifiers, network requirements and approved usage scope from the
   authorized GenAI.mil API portal. Confirm explicitly that this commercial
   Firebase project and this credential are authorized for the intended
   hosting and data flow. No guessed endpoint, model, or vendor fallback.
3. If authorization permits, implement the live provider on a separately
   reviewed branch with a fixed server-side endpoint, scoped secret, bounded
   response size and token limits, real request cancellation/timeout,
   sanitized errors, and an explicit deployed live gate. Preserve the mock
   path and keep unrestricted free-form generation disabled.
4. Start live use only with the fixed synthetic connection test and then
   separately authorized, server-owned public topic prompts defined in
   functions/lib/boudreaux-demo.js. Clearly report mock vs live; never let
   a mock success be mistaken for provider connectivity. No applicant data,
   user-entered prompt text, or mission statistics in the live payload.
5. Test role checks, denied live requests, disabled feature flags, API
   failures, rate limits, secret rotation and emergency stop. Confirm actual
   service account IAM and App Check configuration. Review concurrent usage
   counters (the inherited cumulative counters are not transactional).
   Do not enable paid services, merge or deploy without owner approval.
6. In a later approved phase, build public-source retrieval with verified
   publication editions, source passages, section citations and no invented
   references. Implement local historical stage and event tracking only
   with well-defined schemas/permissions. Keep sensitive data local unless
   the entire architecture is expressly authorized. Any write actions must
   be explicitly confirmed, validated, authorized, idempotent and audited.

Do not change Firestore rules or broaden the gateway's database permissions
just to enable AI. No production deploy or live API request is needed to
review this branch.
