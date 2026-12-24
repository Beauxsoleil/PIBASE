# Phone workflow integration, draft review

This branch supersedes the standalone prototype for integration testing. PR #65 can stay isolated. The previous storage review README describes the earlier pure planner. This draft adds an SDK adapter, with both mobile entry points disabled. No canonical policy changes are included.

## How to review

Run the existing shared-rules GitHub check on this branch. Its demo-pibase-muse emulator loads the canonical suite first, then runs the same composed rules directly. It tests the same transaction adapter imported by the phone. Node queue and PWA tests, a Chromium harness using a fake SDK, and scanner tests run afterward. Locally the browser check requires Google Chrome or CHROME_BIN. Do not run an enabled build against a live Firebase project for synthetic QA.

## Behavior and boundaries

- WORKFLOW_ENABLED in index.html and EVENT_REVIEW_ENABLED in events.html are source constants. Neither has a URL or browser-storage override. A server-only owner read gates the phone workspace. Firestore remains the authority. Review the active policy before activation. Existing readers and assistants keep their original routes.
- Today joins in-memory task snapshots to the authorized applicant list, including a single generic legacy reminder if no deterministic conversion exists. Follow-up dates use local calendar days. Archived and Enlisted records are excluded. Weekly review is a rolling seven-day task view. The existing record-based Boudreaux payload remains independent.
- Manual stage, archive and restore writes for an existing owner-edited record use the form's original snapshot and a Firestore transaction. The transaction checks for stale edits, changes stageEnteredAt only on a canonical stage change and writes matching structured ledger and event documents. The transaction also sets workflowOps/{recordId}/heads/current to the single operation ID for this change. Two different receipts cannot attest the same transition. This pointer is separate from the immutable operation document. Existing parent forms and mirror helpers stay separate. New applicant creation, other writers and off-app changes have no guaranteed timeline. No history is invented.
- Checklist instances are pinned. No template is authorized in this build. Unverified references show review due. No live retrieval, bulk import or AI mode. Before activation require a reviewed, versioned catalogue, freshness enforcement and approved retention. Composed rules enforce calendar validity, including leap years. They require a separately provisioned workflowCatalogue/{templateId}_{version} entry with approved status, matching stage and item, verifiedAt and reviewDueAt timestamps. No client has catalogue publishing rights. No entries have been provisioned outside the emulator.
- An additional proposed owner-only path under events/{id}/workflowReviews/aar or eventResults/{existingKey}/workflowReviews/aar keeps bounded review fields off parent results, notes, calendar and kiosk. This path needs separate approval. Only saved parents can receive reviews. One stable follow-up ID per review protects retries. Edits to an AAR never silently change a task. Task creation needs a separate record selection and confirmation. Its transaction rechecks review revision, task ID, action and due date before creating a new task. No event text goes into the task.
- No production migration command is provided. Legacy conversion remains dry-run only. Do not treat a submitted receipt as authority to update a different entity. Clear the UI on permission loss or sign-out. No private local persistence is added. Static shell revision v53 caches code only for the new feature.

## Release checkpoints

Verify the live project, role roster, deployed rules, hosting and retention authority separately, without copying applicant data or secrets. Compare canonical and root mirrors, isolate the eventual proposed policy diff, repeat all role and shared Warrior Challenge tests, and require explicit rules approval. A separate activation review must exercise auth changes, network loss, concurrent forms, stale snapshots, time zones, event key reuse and physical iPhone, Pi and legacy iPad checks. Review the complete phone with emulator-only Firebase configuration before enabling either switch. Treat Pages merges as rollouts. Avoid any change to the existing GenAI.mil configuration.

Rollback by reverting the mobile release with flags off, issuing a fresh cache version, and restoring the prior approved rule pair if it changed. Keep additive records dormant under retention policy. Never delete or migrate records automatically.

## Signed-in regression

Use Node 22, Java 21 and Google Chrome on Linux. From security/muse run `npm --prefix tests ci --ignore-scripts --no-audit --no-fund` then `npx --yes firebase-tools@14.17.0 emulators:exec --project demo-pibase-muse --only firestore 'npm --prefix tests test'`. The suite starts a nested Auth emulator and a loopback-only fixture server. Use a disposable emulator with fictional data only.

The phone test enables workflow in the served copy, signs in an owner, exercises double submission, completion and a manual stage change, checks sign-out cleanup and signs in a restricted assistant. It verifies persisted task, timeline, receipt and legacy reminder state. It substitutes the pinned test Firebase SDK and local configuration and omits ancillary scripts. This does not verify production configuration, full installed PWA behavior or physical devices.
