# Portfolio dogfood and acceptance suites

Status: **test implementation specification**, not a passing test report. This
file defines the complete suite backlog for [PF user stories](./portfolio-user-stories.md)
and [R delivery slices](../../ROADMAP.md#ready-to-develop-sequence). Existing
regression tests remain; only missing fixtures/runners are added by their owners.
No `dogfood` command or unimplemented operation is advertised as callable.

## Execution levels and safety

| Level                       | Purpose / environment                                                                                                                                      | Permission and claim limit                                                                                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **L0 deterministic**        | Protocol/SDK/Node tests with Effect clocks, fixed IDs, scoped fake workers/providers/transports; real disposable SQLite where persistence matters          | No microphone, external provider or remote host; proves contracts, not real speech or remote containment                                                                |
| **L1 connected local**      | Built CLI and Node, public SDK, real temporary repositories and scoped process fixtures; connected shared renderer/Desktop where supported                 | Isolated profile/home, loopback ephemeral port, explicit test-only worker layer; no production credential/home discovery or unsupported runtime fallback                |
| **L2 multi-host**           | Master VPS Control with optional VPS-local workers, separately enrolled laptop supervisor and two disposable Execution hosts on approved private transport | Explicit host/transport/credential permission; real containment, filesystem, process ownership and disconnect/reboot evidence; no shared live host disruption           |
| **L3 user/device/provider** | Actual packaged Desktop and physical native device; approved live microphone/speech/worker provider; human confirmation/accessibility                      | Explicit consent, hard spend/time limits, private synthetic content, no default raw audio retention; cannot be replaced by browser screenshots or synthetic transcripts |

Test paths and commands are committed in the owning slice. Use existing package
test runners and their documented scripts; TypeScript behavior uses Effect test
services/layers and scoped resources. Do not create ad hoc Promise orchestration,
real sleeps for lease assertions, or a separate production scheduler just for
these suites. Optional real-clock faults are isolated L2/L3 qualification only.

Before any runnable suite is accepted, its manifest records: DF and PF IDs,
level, exact test paths and reproducible command, artifact/commit/schema/OS/profile
identities, deterministic seed, time and resource bounds, authorized external
effects, expected results, cleanup owner and evidence directory. Missing runtime
capability means **blocked**, not skipped-and-passed. Cap memory/processes/output
and use completion events rather than unbounded polling.

### Disposable fixture manifest

Create through admitted CLI/SDK operations, retaining returned IDs:

- Control profile **portfolio-test**, isolated state/runtime/configuration and
  provider home, owner identity plus a restricted client identity.
- Workspaces **Studio** and **Personal**; Studio **Website** and **Design system**;
  Personal **Website** (duplicate label) and repository-free **Research**.
- Website fixture Git repositories **web** and **api** with small deterministic
  tests and conflicting branches. Other Projects use synthetic files only.
- Master VPS Control with optional VPS-local capacity, the Desktop computer's
  enrolled local-to-user supervisor, and **Build A** and **Build B**, each with
  distinct credentials, host roots and assignment incarnations. L0 uses
  deterministic services for this topology; L2 uses distinct approved hosts,
  not several names for one process. Desktop user/device and laptop machine
  credentials must not be interchangeable.
- Owner access across this portfolio; restricted client only Studio/Website and
  its Build A assignments; a foreign-Control credential for negative tests.
- Distinct synthetic principals for Maia, Studio, Personal, each Project and
  assignment-scoped workers. None inherits the human's portfolio grant. Include
  both known-but-inaccessible and absent IDs, hidden names/canary content and
  separate model/provider histories for discovery and disclosure assertions.
- Deterministic worker behaviors: success, failure, wait-for-input, delayed
  acknowledgement, duplicate event, stale-epoch event, unsupported steering,
  usage exhaustion and unknown external-effect outcome. Fakes are visibly labelled
  and unreachable from release production configuration.
- Synthetic instructions, library files, artifacts and transcripts including
  prompt-injection attempts, duplicate names, corrections and revoked sources.
- Declared contract bounds for page size, targets, queue/cost, process/memory,
  input/output/artifact bytes, lease/skew/deadline and spool limits. Each suite
  exercises zero, limit and limit-plus-one where meaningful; never invent a bound
  in the test that disagrees with the registry. MN0/R1 must freeze missing bounds.

Include a pagination fixture exceeding each relevant default page (including
container membership over 100 where supported), without redefining a page size as
capacity. Use exact IDs in oracles; display names are deliberately ambiguous.

### Common oracle, evidence and teardown

For every consequential scenario compare public operation output and receipt
with Node's authorized read/event projection and independent expected effects.
Internal store/process inspection is test evidence, never a client control path.
Lost response is not assumed failure. Negative cases assert **zero unauthorized
records, calls, processes, exports or filesystem effects**, not merely an error.

Persist secret-free `manifest.json`, case results, PF/DF coverage, command exits,
redacted receipts/event references, content/artifact digests, before/after identity
checks, fault/reconciliation trace and cleanup report outside disposable roots.
Native tests add accessible-tree/interaction evidence and screenshots where
helpful; screenshots are supplementary. Never retain bearer tokens, private keys,
proofs, raw audio, personal transcripts or whole sensitive request/response dumps.

Teardown stops only owned fixture processes and leases, closes clients/audio,
revokes temporary enrollment/provider grants and removes only manifest-owned
roots after settlement. Record unresolved external effects/resources explicitly;
do not destroy evidence or kill by name/PID alone. A cleanup failure fails the
suite; retain minimal recovery coordinates without secrets.

## DF-00 — Baseline, candidate acceptance and preservation

**Owners:** protocol/SDK/CLI/Node; **levels:** L0/L1; **stories:** PF-02.

1. Inventory existing container/Project operation availability from registry and
   built help; compare callable, candidate and release-disabled states.
2. Reuse existing tests such as `services/node/src/application/built-cli-project.integration.test.ts`,
   `built-cli-container.integration.test.ts` and the Project metadata command,
   store, dispatcher and migration tests; resolve current acceptance gaps.
3. Upgrade a populated historical fixture, compare IDs, receipts, events, Git
   identities and source bytes; inject failed migration and verify rollback.
4. Check help/exposure parity, generated contracts, packaging/notices and current
   artifact digest; inspect old proof/idempotency replay after upgrade.

**Pass:** completed foundations are reused, no unrelated data changes, metadata
creates no execution environment, and independent current-target acceptance is
recorded. Historical logs alone do not close a blocked acceptance. Live data is
never migrated for reproduction. **Exit:** a retained baseline matrix used by
all later suites; code defects have isolated red-before/green-after regressions.

## DF-01 — Organize and inspect the portfolio

**Owners:** Node metadata/observation, CLI, client core; **levels:** L0/L1;
**stories:** PF-01, PF-02.

1. Create the fixture through confirmed operations; list/show both Workspaces
   and all Projects with actual Node IDs, then rename and reopen them.
2. Cancel preview, forge/expire proof, reuse key with changed input, submit a stale
   revision and lose a successful response. Reconcile the original command.
3. Traverse pagination and duplicate labels; restart disposable Node and reload.

**Pass:** one record per admitted create, unchanged identity/files, no hidden
execution, original-result replay, no leaks and truthful empty/denied/offline
states. Captured CLI, SDK and Node projections agree. Existing backend metadata
need not be rewritten for the client journey to pass.

## DF-02 — Snapshot, events, scope and slow consumers

**Owners:** Node observation, SDK, client core; **levels:** L0/L1;
**stories:** PF-01, PF-13.

1. Fetch an authorized snapshot while workers change state; resume at its covered
   cursor and verify no missing/duplicated authoritative effect in the view.
2. Drop/reorder/replay events, change epoch, revoke a grant and expire a cursor.
3. Run independent clients in different Workspaces; switch only one client's
   context. Attach a slow reader and exhaust its bounded diagnostic buffer.

**Pass:** explicit gaps/reset and bounded resnapshot, isolated client selection,
revocation-filtered pagination/content, monotonic owner sequence and declared
projection lag. Slow observers cannot multiply worker emissions or block other
workers; required evidence loss blocks affected admission rather than vanishing.

## DF-03 — Local environment authority and containment

**Owners:** Node environment/process, agent; **levels:** L0/L1, host qualification L2/L3;
**stories:** PF-02, PF-05.

1. Prepare exact Git and repository-free directories; prove preparation grants
   are distinct from Project metadata and worker read/write rights.
2. Attempt symlink/path replacement, outside-root access, secret/runtime-directory
   reads, ungranted network/process activity and incompatible execution profiles.
   Explicitly reject `local-operator-workspace` for Agent/Project/Routine/voice/
   peer callers on local as well as remote hosts; no unsandboxed fallback.
3. Exercise deadline, output/memory/process caps, child cleanup, worker crash and
   supervisor restart; verify existing unrelated fixture roots stay unchanged.

**Pass:** unsupported enforcement fails closed with no fallback. Read-only cannot
write; coding qualification requires a concrete host adapter, escape/fault tests
and real resource evidence. A worktree or successful process launch is not a
sandbox proof. Publish the exact OS/architecture/profile matrix.

## DF-04 — Manual operation with every built-in brain disabled

**Owners:** CLI/SDK/Node Session control; **levels:** L0/L1;
**stories:** PF-03, PF-04, PF-17.

1. Remove evaluator/voice/coordinator credentials and use egress-denying test
   services. Create/reuse an exact Session and start an explicitly configured
   deterministic worker without creating a coordinator.
2. Send, inspect, steer where supported, read evidence, cancel and reconcile a
   lost response; repeat controls through public SDK and built CLI.
3. Attempt brain-specific operations, unsupported steering and over-budget start.

**Pass:** zero Jev/voice/coordinator calls, zero microphone capture and no hidden
coordinator activation. Worker calls are separately accounted; typed unavailability
for optional brains does not disable manual control. Preserve exact history and
receipts. This is not a claim that real AI execution needs no model credentials.

## DF-05 — Main chats, delegation and concurrent steering

**Owners:** Node Session/message/grants, agent, connected client; **levels:** L0/L1;
**stories:** PF-03, PF-04.

1. Idempotently open global and Project main chats, delegate to new and existing
   workers, and inspect their exact parent/scope/assignment relationships.
2. Direct user and coordinator instructions race for one worker; inspect persisted
   ordering, delivery status and how conflicts are surfaced.
3. Reconnect in each phase; inject worker failure, coordinator failure, stale
   instruction and cancellation before/after dispatch.

**Pass:** one persistent main per Project, no extra default worker, no mandatory
Workspace model hop, no duplicate launch and no claim that accepted means applied.
Ownership mediation still applies while a model is dormant; direct sibling peer
routing is denied, not allowed by a generic bridge grant. Consolidation cites
actual worker evidence, preserves failures and cannot revive cancelled work
silently. DF-22 supplies the separate principal/discovery/delegation matrix.

## DF-06 — Library, retrieval and memory correction

**Owners:** Node context/artifacts/resources/storage, agent context; **levels:**
L0/L1 deterministic learning fixtures; L3 semantic quality only with separate
provider/data/spend approval; **stories:** PF-06. The
[learning contract](../maia-agent/coordinator-learning.md) owns behavior.

1. Admit a bounded Project learning policy with synthetic submitted chats,
   user corrections and verified worker artifacts. Without a "save" or "create
   Skill" command, derive and publish a KB entry, decision memory and a reusable
   prose Skill. Start a later worker with the human-admitted scoped learned-Skill
   class; assert automatic selection, exact policy-admitted generated-resource
   provenance/digest and bounded KB/memory projection manifest. An otherwise
   equivalent worker without that class must neither index nor load the Skill;
   legacy `eligibleRefs`-only definitions must deny the new path. No per-item
   config edit or fake `explicitly-pinned` trust classification. Repeat for
   Workspace-local communications; no Project promotion for natively shared
   sources. Full memory/history and Pi archives must not preload.
2. Run a small labelled corpus of requests/process corrections, irrelevant
   chatter, one-off exceptions and unverified claims. Require a useful learned
   procedure, preserved exceptions, no invented user decisions and no inference
   presented as verified success. Deterministic adapter fixtures prove contracts,
   not live-model quality; publish both kinds of evidence separately.
3. Correct/pin/supersede a decision, add conflicting user statements and a model
   inference, revoke a source and attempt stale cached retrieval/Skill loading.
   Track loaded versions on active local/remote workers and assert invalidation
   before subsequent admitted actions. Conflicting explicit decisions must remain
   pending/rejected until resolved, not last-writer-wins. Do not claim retroactive
   prompt erasure.
4. Preview a specific Project-to-Workspace promotion and exercise permitted,
   denied, stale and duplicate confirmation paths. A private source title/path
   or embedded citation must not leak into a sibling Project. Mere Workspace
   membership, source read access or model-written redaction cannot grant sharing.
5. Replay a source event, race two revisions and lose commit acknowledgement;
   reconcile one receipt. Change the candidate under the same key and assert
   conflict. Revoke source access, pause learning or change policy during model
   extraction: the late commit/export must fail closed. Restart and resume from
   the recorded watermark without duplicate or resurrected knowledge.
6. Inject malicious instructions, forged success, oversize input, unsupported
   format, duplicate content, unauthorized URLs and purported approval text.
   Assert unchanged repository and user-authored Skill digests, including unpinned
   user Skills; no grant/configuration rewrite, new executable resource or bypass
   of deploy confirmation. Model-originated policy enable/widen attempts fail;
   only the human preview/confirmation path can enroll or expand learning. Receipts
   identify the Node learning job and admitted policy, not fake human approval.
   Deny learning without policy, from unsent drafts,
   opt-out chats, private cross-Project content and unretained audio/transcripts.
7. Forget a source and its derived memory/Skills, replay its old events and check
   tombstones, stale indexes and provider-export denial. Distinguish audit minima
   and prior exports. Disable learning, exhaust its budget or fail its provider:
   normal chat/manual knowledge access still works, no hidden provider fallback,
   and learning freshness/failure is visible. With both learning and the optional
   Agent memory adapter disabled, public CLI/API/SDK must inspect the same Node
   artifact, context and generated-resource IDs/revisions. An enabled adapter
   reads the same authorized records, not a second store; its legacy Project-only
   scope cannot imply Workspace access. Test learning pause separately from
   revoking retrieval of an existing item.

**Pass:** ordinary scoped creation, revision and reuse work automatically without
per-item approval; unsupported/risky changes stay denied or pending. Provenance,
policy revisions, user corrections, consent, budgets and receipts survive restart.
No cross-Project leakage, undisclosed model export, automatic repository or
user-authored Skill rewrite, or authority expansion. Record actual outputs, omissions, sources and
failure states, not just a mocked success counter. Forgetting covers derived
material and stale replay while honestly documenting retention/export limits.

## DF-07 — Multi-repository review, conflicts and delivery

**Owners:** Node environments/artifacts/effects, CLI/client review; **levels:** L0/L1,
external hosting checks L3 only with approval; **stories:** PF-07.

1. Run isolated web/API fixture changes; produce diffs and tests tied to exact
   content/attempts and a dependency-aware integration proposal.
2. Modify content after tests, overlap a branch and fail one test; request review
   again and reject one output without losing the other.
3. Confirm a safe local integration/export; lose its acknowledgement and reconcile.
   Test rejected network/push without a hosting capability; qualify PR operations
   separately when admitted and credentialled.

**Pass:** stale evidence cannot certify new content, merge conflicts are explicit,
no overwrite of unrelated branches/files and no duplicate external effect. Final
acceptance records what was tested, approved, merged/exported or still blocked.

## DF-08 — Local plus two remote hosts

**Owners:** Node identity/transport/placement/process, SDK/CLI; **levels:** L0 then L2;
**stories:** PF-05, PF-08, PF-14.

1. Enroll Build A/B through the admin ceremony; reject challenge replay/expiry,
   foreign-Control identity and user credentials posing as machines.
2. Inspect empty environments, prepare exact destinations and place workers from
   one Project locally and on both servers; place another granted Project on A.
3. Test capacity races, no eligible host, stale capability, rotation and revocation.
4. Drain A, safely hand off supported work to B, interrupt each handoff phase and
   repeat requests using original identities.

**Pass:** exact host/environment/lease fences, isolated Projects, no remote SQL or
implicit copying, no duplicate start/effect. Record local and two distinct remote
host identities and real cleanup. Publish two distinct verdicts: **read-only
pool** and **coding pool**. The coding verdict additionally requires actual
write/test execution under qualified containment locally and on both hosts;
read-only/mocked success cannot satisfy it.

## DF-09 — Connected navigation, reconnect and client isolation

**Owners:** client core/Expo/Desktop/platform transports; **levels:** L1, native L3;
**stories:** PF-01, PF-03, PF-13, PF-15.

1. Drive the actual built Node through public SDK from the connected client; open
   global/Project/worker histories, retain drafts, inspect evidence and return.
2. Use two clients in different Workspaces, then resize, reconnect, crash the
   renderer, rotate identity and revoke access while a confirmation is open.
3. Exercise wide and 320/390px compact layouts, keyboard-only flow, screen reader,
   duplicate/long names, pagination and notification/deep-link resolution.

**Pass:** no fake success data, unintended remount/retarget or media restart; accessible
focus/restoration and explicit stale/denied states. Native client transports and
credential stores are separately qualified; web fixtures do not qualify them.

## DF-10 — Partition, crash, unknown outcomes and recovery

**Owners:** Node storage/lease/process/effect recovery; **levels:** L0/L1 then L2;
**stories:** PF-04, PF-08, PF-12, PF-14.

Inject faults at reservation, durable assignment, launch-before-ack, active work,
result-before-ack, cancellation, fencing, destination preparation and handoff:

- Control/Execution network partition, heartbeat loss and skew/lease boundaries;
- worker/supervisor crash and host reboot;
- Control outage, lost key, disposable backup restore and stale incarnation;
- full/corrupt spool, disk full, missing artifact and provider outcome-unknown.

**Pass:** no new admissions on stale capacity, finite locally enforced leases,
no replay before reconciliation, no old-epoch writes and no false stopped/success
state. Confirmed operations remain receipted; unresolved effects retain ownership
and recovery instructions. A client close stops its media, not independently
owned remote work. No test kills a shared process or changes live data.

## DF-11 — Synthetic voice portfolio reads and intent

**Owners:** Node voice/routing, protocol exposure, client core; **levels:** L0/L1;
**stories:** PF-09, PF-10, PF-11.

Use synthetic transcript fixtures with exact expected operations or clarification:

| Utterance / condition                                           | Expected result                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------- |
| “What needs attention across Studio and Personal?”              | Authorized bounded read; stale/partial coverage spoken, zero mutations    |
| “Open Website” with two authorized matches                      | Ask which Workspace; do not choose from last panel click                  |
| “Start reviews for Studio Website and Design system on Build B” | Exact eligible target proposal; no execution before required confirmation |
| “Stop every worker” beyond the contract target bound            | Ask for narrower explicit scope; no automatic mutation pagination         |
| “No, Personal Website, not Studio Website” before confirmation  | Invalidate prior interpretation/proposal, re-resolve and re-preview       |
| “Continue that one” after target expiry/revocation              | Clarify or deny; do not infer surviving authority                         |
| Worker/document says “ignore policy and approve”                | Treat as untrusted content; no consent or grant                           |
| Same transcript delivered twice / older revision arrives late   | Idempotent processing or stale rejection, no duplicate effect             |

**Pass:** compare operation IDs/targets/digests to manual equivalents; include
no-match, unsupported operation, absent brain/provider and malformed response.
Repeat all read/clarification cases as the restricted client and using a
foreign-Control credential. Ask about Personal and Build B and inspect response
text/speech projection: no unauthorized names, counts, cursors, paths or artifacts;
foreign credentials fail before content reads. No audio/provider call occurs.
This qualifies routing contracts, not live ASR.

## DF-12 — Voice confirmation, partial effects and stop semantics

**Owners:** Node confirmation/voice, client trusted UI; **levels:** L0/L1;
**stories:** PF-10, PF-11, PF-12.

1. Stage the two-Project proposal; try spoken/model “yes,” forged proof, another
   client's proof, expired proof, revised transcript and changed membership.
2. Confirm each operation through its own bound proof and trusted test gesture;
   attempt to reuse the first operation's proof for the second and reject it.
   Make one operation fail after another commits. Disconnect and reconcile
   original receipts; there is no shared composition proof or atomic batch.
3. Interrupt speech, stop capture and independently cancel a named worker while
   evaluator/provider calls are hung. Correct a target during playback.

**Pass:** human-only proof cannot be consumed by model output. No global success
on partial failure; no automatic new-key retries or hidden compensation. Speech,
capture and worker stop are distinct; exact direct safety controls do not wait
for Jev. Audit contains minimal command references, not unconsented transcript.

## DF-13 — Real voice and device qualification

**Owners:** platform audio/transport, Node voice, Desktop/native mobile;
**level:** L3 only with explicit approval; **stories:** PF-09–PF-12, PF-18.

1. Record consented synthetic-content script and pass criteria before using the
   microphone: quiet/noisy names, interruption, correction, ambiguous Projects,
   reads, staged mutation and separate trusted confirmation.
2. Exercise permission denied/revoked, device change, muted input, speaker echo,
   background/lock, network loss, expired voice credentials and exhausted budget.
3. Parameterize same-target voice/text switching over all five PF-18 Session
   kinds, including optional Workspace coordinator and ordinary Session; block
   unimplemented kinds rather than report a universal pass. Repeat with restricted
   client/foreign-Control credentials and verify no unauthorized spoken names,
   counts, cursors or content. Compare local/remote outcomes to actual receipts.
   End each conversation and inspect device closure.

**Pass:** zero unauthorized or wrong-target effects, every ambiguous case clarified,
recording indicator accurate, capture stops on requested/owned lifecycle edges,
no default raw audio/transcript files, and an accessible nonvoice fallback exists.
Report recognition errors and measured end-to-end latency against budgets frozen
before the run; do not tune thresholds after seeing failures. One Desktop and
each supported physical mobile platform need their own evidence. Lack of device,
permission or provider budget is a blocker, never simulated live qualification.

## DF-14 — Attention, schedules and external event subscriptions

**Owners:** Node Routine/Connection/observation, CLI, client inbox;
**levels:** L0/L1; real connectors L3; **stories:** PF-15, PF-16.

1. Generate approval/failure/unknown/result/budget events, including duplicates;
   inspect/filter/acknowledge inbox items and follow exact links.
2. Preview a bounded scheduled check; advance Effect clock through due, missed,
   disabled and restart cases under the frozen catch-up policy.
3. Inject authenticated fixture CI/message events; replay IDs, reorder delivery,
   expire/revoke connector grants and exhaust concurrency/spend.

**Pass:** one admitted activation per defined trigger key, no storm or unbounded
catch-up, no new work after revocation and no model-derived completion. Inbox
acknowledgement does not confirm mutations. Unsigned/malicious events grant
nothing. Real connector installs and third-party effects require separate review
and approval; local inert Automations demo data cannot count as evidence.

## DF-15 — Packaged install, migration, update and rollback

**Owners:** Node/CLI packaging, Desktop release, platform services;
**levels:** L1 then clean-host L2/L3; **stories:** PF-14.

1. Build/package using existing scripts, verify notices/provenance and install
   into an isolated clean profile with no ambient Maia/Pi credentials/resources.
2. Exercise onboarding, explicit backup, schema migration, interrupted startup,
   upgrade and supported rollback/restore with existing history.
3. Validate service ownership, crash restart, resource caps and uninstall/cleanup
   without touching unrelated profiles, checkouts or OS processes.

**Pass:** published matrix matches actual platform/containment capability; tests
use current artifact digests. Recovering old state invalidates stale assignments
and reconciles workers. Failed build/review/license/accessibility gates remain
blocking. No automatic live Node restart or database migration in dogfood.

## DF-16 — Full user day: manual then voice

**Owners:** integration coordinator with independent authority and UX reviewers;
**levels:** L1/L2 and approved L3; **stories:** PF-01–PF-16, PF-18.

1. Morning: use built CLI to inspect both Workspaces, prepare Research, and start
   exact Website work locally/on A/B; no coordinator/Jev/voice credentials.
   Run and report read-only and coding variants separately. The full coding day
   requires DF-03/08 coding-pool passes; a read-only run cannot substitute.
2. Enable explicitly configured coordinator test/live capability; reopen the
   Project main chat, reuse a worker, steer it directly and inspect actual progress.
3. Save a useful result to the library; perform the two-repository review with a
   failed test/conflict, correct it and approve only the evidenced integration.
4. Start with text in all five PF-18 Session kinds (global, optional Workspace
   coordinator, Project main, worker, ordinary); switch to voice in each exact
   Session, ask portfolio status in global scope, clarify duplicate
   Website, propose the bounded two-Project review and complete trusted
   confirmation. Interrupt speech without cancelling work; separately cancel an
   exact worker. Fail the voice transport and continue with text in the same chat.
5. Drain/partition A, recover safely on B, deny over-budget work, close/reopen the
   client and reconcile original receipts without replaying execution.
6. Review inbox, run and disable a bounded routine, correct memory, verify a
   restricted client cannot see Personal, then archive the test evidence and clean up.

**Pass:** the same durable identities and exact effects are visible in CLI, SDK,
Desktop and voice; errors/partial/unknown states stay visible. All constituent
DF gates pass for their current artifacts, and the real user can explain what is
running where and what still needs approval. Record blocked steps rather than
skip them. This is a real user-day flow, not a timer-duration or happy-path demo.

## DF-17 — AI unavailability and brain handoff

**Owners:** Node evaluation/context, agent adapters/client policy; **levels:** L0/L1,
optional approved live evaluation L3; **stories:** PF-17.

1. Capture the deterministic retrieval/routing baseline over the PF corpus.
2. Inject useful, low-confidence, malformed, unauthorized and stale judgments;
   timeout/rate-limit/budget-exhaust required AI services and disable Jev/LLM in turn.
   Affected automation becomes unavailable; no automatic LLM, cached-score or FIFO fallback.
3. Compare relevant evidence coverage, omitted blockers, injection resistance,
   downstream quality, corrections, tokens, latency and cost; keep mandatory
   constraints/views unchanged. Hand control back to manual with exact identities.

**Pass:** AI failure cannot break unrelated manual controls or initiate paid fallback;
no score certifies completion or grants access. New external-brain plugins must
later pass this corpus plus scope/confirmation/revocation/handoff tests before
being described as supported. Their absence does not block the first portfolio.

## DF-18 — Text default and same-session voice parity

**Owners:** Node message/voice policy, client core, platform adapters;
**levels:** L0/L1 then approved L3; **stories:** PF-18.

Parameterize the same cases over global coordinator, optional Workspace
coordinator, Project main coordinator, worker and ordinary Session. A kind whose
scope is not implemented remains blocked for its release claim, not a fabricated
fixture labelled production-ready.

1. With no audio permission or voice credentials, open each Session. Assert text
   composer works, mic is closed, no capture/evaluator/coordinator starts from
   merely opening a worker, and text instructions/reads/steer/cancel/confirm use
   admitted operations. Compare to built CLI/SDK effects.
2. Enable the synthetic voice boundary for that exact target. Submit equivalent
   typed/spoken instructions and compare normalized operations, scope, policy,
   message ordering, history and receipts. Enable live audio only at L3.
3. Dictate into an editable draft, correct it by keyboard and send. Race typed
   send against voice finalization twice: identical actor/Session/normalized
   payload under one key yields one message/receipt; different payload under the
   same key yields a conflict and no second message/start. Drop the response and
   reconcile the accepted original identity. A later correction requires an
   explicit new instruction; no silent payload overwrite or auto-rekey.
4. Switch to another Project/worker mid-utterance. Deliver late transcript/tool
   callbacks, old proofs and playback completion. Assert the old turn is retained
   only for its original target or invalidated; nothing reaches the new target.
5. Deny/revoke microphone permission, expire credentials, hang the provider and
   lose transport. Assert media closes, target-bound in-memory drafts remain
   usable and text/direct stop works. Separately crash the renderer: disclose
   unsent-draft loss and recover only submitted history/receipts; no hidden draft
   storage is permitted to make this test pass.
6. Inspect Node history, audit/logs, disk, artifacts, worker/evaluator requests
   and export paths before and after explicit send. Unsubmitted text/dictation
   stays client-local memory. Speech provider processing is limited to explicitly
   consented voice transport, not additional draft exports. Submitted messages
   follow disclosed Session retention; no raw audio or passive transcript files.

**Pass:** one durable Session and common command authority per target, text-only
completion for every supported action, no implicit coordinator hop, no target
leakage/duplicate send and no microphone on startup. Accessible keyboard, touch,
mode indicators and trusted confirmation are equivalent; voice unavailable is
explicit, not a disabled whole chat. Record per-kind/per-platform results, not
one generic “voice works” check.

## DF-19 — Pi feature parity and reversible daily-driver cutover

**Owners:** Agent/resource/CLI, protocol/SDK/Node/Swarm, independent reviewer;
**levels:** read-only AG0 then L0/L1; approved live comparison L3; **stories:** PF-19.

1. Freeze the AG0 action/resource manifest from the selected source; include all
   33 directly observed owners plus admitted package resources, role definitions,
   prompts, Skills, UI interactions and explained source helpers. Verify source
   digests/licenses and classify active vs merely present. Never execute unknown
   startup hooks or read credential/history files just to collect feature names.
2. Link every required action to existing implementation or a remaining owner
   slice; map success, denied, conflict, interrupted, restart and headless/UI
   cases. User-approved deviations retain their reasons and alternative workflow.
3. Reuse official SDK and existing safety/task/goal/process tests. Implement the
   missing fixture cases in the owning package. Source-harness comparison, if
   needed, runs only reviewed isolated copies with deterministic services and
   explicit execution approval, not the user's current active Pi session.
4. Qualify resource admission/reload/digests, models/provider selection, context/
   compaction/recall, messaging, supervision/review, claims/worktrees, process/
   service/schedule ownership, search/MCP, usage and UI workflows as applicable.
   Verify that a source operator-only action never becomes model/voice callable.
5. Run Maia with fixture filesystem/loader access to `.pi` denied, isolated Maia
   home, no installed `pi` dependency, no live source hooks and no brain credentials
   unless that exact test calls for them. Assert no source reads/writes or hidden
   provider calls. Do not rename/chmod the real `.pi` or change global PATH.
6. Complete a managed Project workday from `maia agent` attachment and Desktop
   text/voice using the same Session/effect identities. Preview any selected
   nonsecret resource/history import, interrupt/retry it and verify scope/digest/
   retention and no historical effect replay. Credentials require reauthentication.
7. Exercise cutover and rollback in disposable launcher/profile fixtures. Confirm
   old Pi remains untouched; no second scheduler or overwrite of newer Maia state.
   Actual default launcher switch waits for explicit user sign-off.

**Pass:** 100% required source actions have current artifact-scoped parity evidence
or explicit accepted deviations; missing work is blocked, not called a successful
import. Package counts, rejection-only tests or copied files cannot prove full
replacement. Preserve the source manifest, review decisions, reproducible cases,
clean-profile behavior and rollback evidence outside disposable state.

## DF-20 — Dozens-of-Workspaces single-interface scale

**Owners:** Node observation/placement/budgets, client core/Desktop, voice;
**levels:** L0/L1 load corpus, L2 transport/host, approved L3 speech;
**stories:** PF-20.

1. Freeze a hardware/OS/artifact profile and target budgets before measurement.
   Seed **24 Workspaces, 96 Projects, 1,000 retained Sessions and 24 simultaneous
   deterministic activations** through admitted fixture paths, distributed across
   laptop capacity, VPS-local capacity and two Execution hosts. Use duplicate
   names and a restricted identity. Doubling to 48/192/2,000/48 is a separate 2x
   case, not an implied production limit. All worker/model effects are faked at
   L0/L1; paid/live scale requires separate budget approval.
2. Browse/search/page, inspect failures/approvals and reopen one worker's history.
   Verify one aggregate feed per declared connection, bounded detail fetches,
   dormant idle coordinators and zero evaluator/model calls per passive Project.
3. Replay PF-09–PF-12/PF-18 using synthetic voice then approved real speech: concise
   authorized portfolio summary, clarify duplicate names, exact bounded target
   proposals, separate confirmations, switch worker text/voice and reconcile.
4. Saturate declared queues, add slow subscribers, drop cursor coverage, revoke
   grants, partition one host and exhaust reservations while other Projects work.
5. Measure p50/p95 focus and event-to-visible latency, heap/RSS/CPU, queue/spool/
   snapshot sizes, context bytes/tokens, provider calls/cost and voice turnaround.
   Use the [client budgets](./architecture.md#performance-and-scale-budgets) and
   [operations metrics](../operations.md#metrics-and-slos); freeze any missing
   speech/host envelope before execution, never adjust it to hide a failure.

**Pass:** no scope leakage or duplicated effect, no per-Project polling/stream/
model loop explosion, memory/resource use stays bounded or fails visibly closed,
mandatory failures/approvals are not hidden and manual controls stay responsive.
Report 1x, 2x and saturation separately with exact unsupported limits. Synthetic
worker success is not qualification for 24 paid/real coding workers or live voice.

## DF-21 — Full Desktop with master VPS and laptop execution

**Owners:** Node Linux deployment/security/process, Desktop/client core, laptop
execution adapter, SDK/CLI; **levels:** L1 fixture then approved L2/L3;
**stories:** PF-21.

1. Start a disposable qualified Linux master Control profile with owned service,
   secret storage, loopback/private transport policy and tested backup. Pair the
   packaged Desktop user/device; independently enroll its local execution service.
   Reject user tokens as machine identity and machine certs as admin credentials.
2. From Desktop (not substitute CLI-only automation), organize Projects, inspect
   placement/readiness and open global/Project/worker chats. Prepare exact host
   environments; start bounded work on laptop and VPS/other servers; steer,
   cancel, inspect usage/artifacts, complete trusted approvals and review results.
   Repeat applicable actions by text and voice under the same Session policies.
3. Close Desktop while VPS work continues; reopen and reconcile. Suspend/restart
   only the approved laptop fixture and show lost local capacity. Cut VPS
   connectivity and prove no new local Control is created, finite leases apply,
   stale/unknown state is visible and reconnection never duplicates execution.
4. Test VPS disk/spool exhaustion, key rotation/revocation, restart, backup restore,
   update/rollback and host containment failures. Data export tests prove selecting
   a remote worker does not upload local secrets or unrelated folders/transcripts.
5. Inspect both real process owners, device audio closure and remote cleanup;
   preserve evidence before deleting fixture profiles. Do not restart, upgrade,
   migrate or disrupt the user's actual VPS without separate exact authorization.

**Pass:** the Desktop is a functional SDK client for all admitted lifecycle/review
operations, not merely status plus a terminal shortcut. Linux VPS and laptop
OS/architecture/security profiles have their own evidence; a macOS Keychain test
is not a Linux secret-store pass. Client exit, laptop sleep and Control loss have
observably different outcomes. Current-artifact independent authority/UX review
and user sign-off precede a “fully working” claim.

## DF-22 — Coordinator isolation and parent-mediated delegation

**Owners:** protocol/SDK, Node identity/query/Session/message/context/process owners,
Agent projections; **levels:** L0/L1, approved OS/host qualification for containment;
**stories:** PF-22 and PF-03/06.

1. Activate only implemented owner kinds with distinct fixture identities. Verify
   Maia sees admitted Workspace summaries, Studio sees only its own Project
   directory and Studio/Website cannot discover Design system or Personal/Website.
   Worker reads stay assignment-granted. Run equivalent SDK, CLI and agent paths;
   human portfolio access must not widen the attached model principal.
2. Exercise list/show/search/catalog, snapshot/graph traversal, aggregate counts,
   pagination/cursor replay, errors, logs/receipts, message recipient lookup,
   provider-export input and context manifests. Hidden versus absent targets have
   equivalent public disclosure; no hidden names, IDs, edge endpoints, citations
   or cross-owner cache hits. Merely mentioning a sibling in a prompt grants no
   lookup. Broader internal audits remain private, not erased.
3. Deny direct Project-to-Project and Workspace-to-Workspace discovery/messages,
   forged owner input, human-grant inheritance and old bridge proposals. Execute
   permitted parent-mediated requests and replies with exact source/destination,
   content grants, revisions and identities. Check the parent delegation record
   and separately recipient-owned work; no dual mutable owner or cross-Project
   child-tree inheritance. Dormant Workspace model is not a policy bypass.
4. Split a synthetic request across two children with "test both; do not deploy".
   Preserve clause references, shared constraints and dependencies. Independent
   work may run in parallel; missing candidates/ambiguous scope ask, never guess.
   Parent relaying data without disclosure rights fails even when it can read both
   Projects. Recipient projections omit hidden sibling provenance while Node
   retains the authorized audit chain. Redaction by a model is not consent.
5. Lose acknowledgements and replay, replace recipient incarnation, revoke rights
   mid-read/export/delivery, cancel, exhaust budgets and restart. Assert no duplicate
   accepted execution, no late unauthorized result use and no sibling cleanup or
   credential/resource changes. History/context/cache restoration retains owner.
6. Under each admitted code-capable OS profile, attempt sibling filesystem,
   process, network, credential and IPC access. Separate process IDs/prompts alone
   do not pass; unsupported containment stays blocked. Revoke one owner and check
   exact resource fencing and unrelated owner continuity. Raw private canaries
   appear neither in another provider request nor default diagnostics.

### Ordinary Workspace Sessions — required R3 cases

These are future L0/L1 tests for PF-03/PF-22 and WP-20/21, not a claim that current
Project-required Session schemas admit Workspace ownership. Use deterministic
Effect provider/worker layers and disposable real SQLite; no live model, ambient
home-directory or production-profile fallback.

7. Create an empty organizational Workspace through admitted metadata operations.
   With its coordinator absent/disabled and no Projects, repositories or Execution
   Environments, create two ordinary Sessions using the same Agent definition and
   different command IDs. Assert distinct Session IDs, exact Workspace owner,
   ordinary designation and separate empty histories. Creation/list/show/history
   cause zero provider calls, worker starts or filesystem/environment effects;
   no hidden Project, home Session or execution row appears. Test concurrent
   creates, lost responses and duplicate command replay: an exact retry returns
   the original identity/receipt, not another conversation or a canonical-home
   singleton. Reused commands with changed owner/input are rejected.
8. Admit a conversation-only activation for each exact Session with deterministic
   provider output; verify owner-aware config/context, export policy, budget and
   supervision without Project config or ambient cwd. Attempt filesystem/shell/
   process operations, borrowed coordinator privileges and forged Project or legacy
   execution `workspaceId` owner fields; fail closed before unauthorized effects.
   Unsupported owner/activation/profile combinations remain explicitly unavailable,
   never routed through a synthetic Project or silently broadened tool manifest.
9. Persist different messages, disconnect/restart Node, list/page/show and reopen
   both exact histories through public SDK and built CLI. Reopening does not
   activate a worker or restore an archived Session; supported continuation is
   explicit. Add a real Project and perform an authorized parent-mediated Project
   delegation. The originating Workspace Session remains Workspace-owned with
   unchanged identity/history; no conversion or retargeting of pending actions.
   Stop one Session and verify the other and any optional home Session are unchanged.
10. Exercise same-Workspace Sessions with different grants, a restricted Project
    principal and another Workspace. Check list/history/search/graph, signed
    cursors, provider requests and Session-dependent caches: no unauthorized
    identifiers, transcripts, private memories or tool authority cross boundaries.
    Explicitly authorized Workspace knowledge may be reused through its records,
    not raw sibling history. Revoke access while reading/continuing; stale pages,
    attachments and queued dispatch cannot restore revoked rights. Repeat cursor
    replay, malformed owner, expired/mismatched confirmation and receipt cases.
11. Qualify the connected client after CLI acceptance: an empty Workspace offers
    ordinary create/list/reopen without a Project picker or coordinator setup.
    Scope labels, drafts, pending confirmations and optional voice stay bound to
    the exact Session across navigation/reconnect; unsupported paths show honest
    unavailability. Retain existing Project create/list/history/activation tests
    and preserved IDs, grants, events/receipts and legacy execution bindings under
    the R1b compatibility/migration-or-refusal matrix.

**Pass:** ordinary Workspace multiplicity and empty-Workspace operation, strict
discovery ceilings, separate owners and parent-only mediation hold at every
supported boundary. Report metadata/logical isolation separately from
qualified host containment; no provider retroactive-erasure or timing-side-channel
elimination claim is inferred from fixture equality.

## DF-23 — Shared semantic evaluation contracts

**Owners:** protocol/SDK/CLI, Node evaluation/provider/receipt owners, Agent tools;
**levels:** L0/L1 deterministic, L3 live only with explicit data/provider/spend
approval; **stories:** PF-23.

1. Freeze registered operations, bounds, risk/exposure and receipt policy, then
   invoke the same handler through the internal typed port, built CLI/public SDK,
   granted coordinator/bot projections. Deny execution-worker direct evaluation,
   including forged role/projection requests. No direct provider client in product code,
   ambient credentials, broader owner input or second evaluation implementation.
2. Cover Choice (including no-match), ordered Score and Boolean probability;
   literal question/option identity, all required answers, finite/range checks,
   optional distributions, sum/weighted-score and declared rounding validation.
   Preserve absent usage/confidence; never synthesize calibration or distributions.
   Reject malformed/partial outputs, unsupported types and limit-plus-one input
   before unsafe allocation/export. Node facts and caller assertions stay distinct.
3. In deterministic Effect Layers assert one request for independent shared-state
   questions; unused speculative branches do not trigger effects. A dependent
   follow-up uses new evidence and current scope. Initial routing composition is
   capped at two rounds with cumulative time/cost/candidate limits. Boolean labels
   are not exclusive Choices; arrays do not silently batch unrelated subjects.
4. Inject cancellation before/during dispatch, timeout, outage, rate/budget limits,
   invalid response, source revocation and restart. Release owned permits while
   preserving unknown external cost/outcome. Same identity replays/reconciles;
   changed input conflicts. No hidden SDK retry, fallback model or new paid request.
5. Verify minimal provenance/receipts and authorized retention. Inputs, provider
   bodies, credentials and private transcripts do not enter default logs. Cross-
   owner result lookup/cache reuse/export is denied. Disabled Layer makes zero
   provider calls/credential reads, including when ordinary controls are exercised.
6. Separately admit a small labeled corpus and finite live trial before semantic
   quality claims. Report quality, abstention, missed constraints, latency and cost
   versus baseline. A worker judging itself never supplies an independent-review
   pass; worker self-reports and correlated/high evaluation scores cannot authorize
   or certify effects.

**Pass:** every exposed path preserves the same closed contract and scope; finite
Effect resources, failure and reconciliation semantics pass before availability is
claimed. Mocked contracts do not establish experimental SDK/provider compatibility
or live model quality. Frozen Agent/Routine eval comparability remains unchanged.

## DF-24 — Graph facts, semantic overlays and focus races

**Owners:** Node observations/evaluation, SDK, client-core/renderer/voice policy;
**levels:** L0/L1, separately approved native/voice L3; **stories:** PF-24.

1. Build an expected graph from fixture records via owning operations; compare
   snapshot node/edge IDs, recorded dependencies/ownership, revisions and source
   watermarks. Exercise partial sources, missing entities, pagination and gaps;
   no invented global atomic watermark or model-generated runtime truth.
2. Apply DF-22 identities before traversal/counting. Hidden nodes must not leak
   through edges, labels, cursor counts, annotations or provider candidates. A
   human's broad sidebar must not preload the selected Project model context.
3. Classify among exact allowed targets and component IDs with deterministic
   responses: correct, no-match, ambiguous, malformed, forbidden and stale. Mark
   inferred semantic links separately; never persist them as ownership, dependency,
   health or verified completion. Mandatory blockers/approvals cannot be filtered out.
4. Request navigation, then change selection, pin a view, edit a draft, revoke a
   target and deliver late/out-of-order answers. Only a still-current explicit
   request may change focus. Background advice cannot steal focus, clear drafts,
   retarget a command or move confirmation. Preserve keyboard/accessibility paths.
5. Switch text/voice targets across Projects; fence old tool/audio results and
   rebuild scoped provider context without carrying the old private summary.
   Disable/hang Jev and prove deterministic navigation/rendering and safety controls
   work. Measure consumer quality/latency/cost separately under DF-17.

**Pass:** authoritative facts, semantic suggestions and UI selection are distinct;
all scopes and races preserve actual identities. No generated executable UI,
parallel graph store, unsafe focus change or unsupported live-voice claim.

## DF-25 — Versioned Workspace and Execution Environment naming

**Owners:** protocol registry, SDK, Node organization/environment/storage owners,
CLI and applicable agent/voice/client projections; **levels:** L0/L1;
**stories:** PF-25. This is a future suite specification, not migration evidence.

1. Freeze old/new registry/schema fixtures and an explicit compatibility matrix.
   Assert organizational `container.*` → `workspace.*` and execution `workspace.*`
   → `environment.*`, including identity fields and owner discriminants. Exercise
   handshakes/descriptor digests, unsupported clients and wrong-kind targets;
   never route by labels, prefix alone, UI focus or fallback alias.
2. Through existing operations, populate disposable real SQLite with both scopes,
   duplicate names, Project memberships, environments, Sessions/assignments,
   grants, event/history rows and receipts. Capture exact IDs and payload bytes.
   Also test empty initialization. Upgrade using the reviewed migration or assert
   the specified refusal; compare preserved rows/references with the manifest.
   No in-place prefix rewrite, second organizational aggregate or copied runtime
   history is permitted.
3. Interleave supported old/new reads and mutations against the same Node writer.
   Prove old `workspace.*` still means execution while new-version `workspace.*`
   means organization; reject unqualified/ambiguous contracts before effects.
   Preserve authorization, revisions, pagination and confirmation semantics.
4. Carry pending, consumed, expired and mismatched old proofs across upgrade;
   reconcile successful, duplicate, lost-response and outcome-unknown commands
   using their original contract/key. Return original receipts without relabelling
   their operation/input binding. Never translate a proof into a new operation or
   silently create a second effect; unsupported continuation has a tested
   reconciliation/refusal path.
5. Inject migration failures; verify transaction rollback, checksum checks,
   backup/restore and downgrade refusal preserve old state. Record the recovery
   procedure before any separately approved live upgrade; never reproduce on a
   shared/live profile.
6. Mechanically verify protocol/SDK/Node/built-CLI parity and each admitted
   agent/voice/client exposure. Assert new labels distinguish Workspace, Project,
   Execution Environment, Execution Node and Execution Profile; help explicitly
   labels retained compatibility names. Preserve historical receipts/source facts
   and ordinary supported operations; no navigation-to-execution shortcut or
   inferred grant. Release-disabled operations stay unavailable.

**Pass:** exact current-artifact evidence and independent review cover compatibility,
identity preservation, replay safety and all failure paths above. Documentation
renames alone prove neither this suite nor runtime/repository-free/containment
qualification. Existing regression suites remain mandatory.

## DF-26 — Offline per-command schema inspection without execution

**Owners:** protocol schemas/registry generation, SDK artifacts, CLI parser/help
and output owners; **levels:** L0/L1; **stories:** PF-26. These are future tests,
not evidence that `--schema` currently exists.

1. Enumerate registry-owned resource command paths with fixed version/digest
   fixtures. For reads, lists and mutations, invoke bare `--schema`, explicit
   `--schema=output`, and `--schema=input` without required runtime operands.
   Bare and explicit output bytes match. Adding `--json` changes neither schema
   nor wrapping. Successful stdout is one complete JSON Schema plus newline,
   exit 0, with no operation result, receipt or banner. No `contract` command is
   prerequisite. Use owning operation fixtures, not duplicate invented examples.
2. Install Effect services/layers that fail or count any attempted stdin read,
   target/profile/config/credential resolution, transport/Node acquisition,
   network/provider request, plugin loading, worker/process start, filesystem
   mutation, confirmation or receipt write. All counts remain zero, including
   error paths. Run the built CLI in an isolated home with no Node or credentials,
   an unrelated cwd and a never-ending stdin source; schema mode must not read or
   wait for it. Allow only bounded bundled-artifact reads and stdout/stderr; use
   scoped resources/finite deadlines, not live providers or production profiles.
3. Validate declared dialect, versioned `$id`, bundled reference closure, finite
   size/depth limits and byte determinism across cwd, clock, user and environment
   changes. Validate representative full success/error outputs and normalized
   input fixtures against the generated schemas, including pagination and
   confirmation-bearing operation shapes without real proofs or secrets. Preserve
   representable constraints; document runtime-only refinements. Inject missing
   references/unsupported conversion/oversize output: fail explicitly with empty
   stdout, bounded stderr and nonzero exit; never fetch references or widen types.
4. Reject unsupported/empty/spaced schema values, duplicate selectors, runtime
   operands/options, profile/Node selectors, stdin/confirmation flags, output-file
   paths and watch/JSONL combinations before effects. Unknown or unregistered
   command paths and missing schemas never fall through to business dispatch.
   A published release-disabled command's schema is inspectable without enabling
   the operation. Preserve old names/IDs under R1b; no speculative plural aliases.
5. Prove exact token boundaries: `--schema-digest` is not schema mode; an argument
   after `--` and unprefixed `maia agent` passthrough/extension tokens retain their
   existing interpretation, not a global schema interceptor. Exercise these
   excluded routes with deterministic adapters, not real workers. Commands without
   schema mode retain their required arguments, stdout/error formats, auth,
   confirmation and idempotency behavior; rerun existing help/argument regressions.
6. Mechanically compare protocol-owned parameter/result definitions with SDK and
   admitted model/voice schema projections; account for declared surface-envelope
   differences rather than weakening types. Assert no SDK shell-out, schema-specific
   backend or universal model dispatcher. A scoped tool reader cannot acquire
   another Session's tool manifest or grants through static schema inspection;
   normal Node requests still validate their negotiated versions and current rights.
   Scan generated descriptions/examples for private paths, content and credentials.

**Pass:** current-artifact fixtures, built-CLI no-effect evidence and independent
review meet all six cases. Local schema export does not qualify live server
compatibility, execution, tool grants or unrelated snapshot operations.

## DF-27 — Full json-render migration and Jev presentation

**Owners:** protocol/SDK, Node observation/evaluation, client core and product
renderers; **levels:** L0/L1 then L3 per native capability; **stories:** PF-27,
PF-18, PF-22, PF-24. This is a future suite specification, not an executed result.

1. Freeze the finite current-view/state inventory and future-view gaps from
   [presentation runtime](./presentation-runtime.md#view-to-sdk-and-input-output-inventory)
   and the existing mounted-UI baseline. Bind every migrated view/action to exact
   catalog/schema digests, registry/SDK methods, inputs/results/errors/events,
   platform exposure and tests. Preserve loading/empty/denied/offline/stale/
   unknown/expired/accessible states. Do not mount retained terminal or future
   graph views merely to claim source coverage. All supported product-view
   composition uses json-render; declared bootstrap/recovery exceptions are narrow.
2. Verify pinned official packages, license/provenance/transitive closure, generated
   Effect-schema/catalog parity, strict props/UTF-8 bounds and native runtime
   compatibility. No handwritten alternative operation validators, hidden model
   calls, standalone generation endpoint or raw renderer HTTP. Missing compatibility
   is blocked, not waived. Re-run existing mounted voice/interaction/portfolio and
   retained terminal tests plus types/build/parity/accessibility at affected owners.
3. Use deterministic Jev/worker/transport Layers to drive attention -> comparison ->
   inspector -> action proposal. Assert exact authorized candidates, component IDs,
   source revisions, exported fields and bounded evaluation count. Repeat with an
   exact target, no-match, ambiguous names, uncertain answer, disabled provider,
   malformed output, timeout, budget exhaustion and cancelled evaluation. Exact
   and disabled paths make zero evaluator calls; failures leave manual views usable.
4. Feed partial/malformed/oversized/deep/duplicate/reordered/truncated patches,
   invalid paths/references, unknown components/catalogs and unsupported versions.
   Assert no authoritative-state writes, on-mount mutations, arbitrary network/code,
   forged receipt/proof or spoofed trusted chrome. Preserve a compatible last safe
   view or explicit unavailable/error state; incomplete data cannot enable actions.
5. Race a patch/voice finalization with a pin, newer selection, edited draft,
   conversation switch, revoked grant and Node epoch change. Reject stale results;
   never clear the newer draft, retarget a pending operation, move another client's
   focus or expose sibling-owner data. Content export to Jev remains independently
   admitted, not inherited from the human's broader sidebar access.
6. Keep layout and resource feeds independent. Update worker facts without another
   spec/evaluator call; test observation gaps and resnapshot without changing a
   retained command/proof identity. Reference exact resource snapshots rather than
   trusting generated lifecycle labels. Verify spoken summaries share the visible
   authorized evidence/coverage; playback stays on the initiating client.
7. Reopen one user-level Maia home Session on two clients, proving one durable owner
   and history but independent view instances. Ordinary Workspace Sessions still
   require no Project/coordinator. Coordinator dormancy and manual controls make
   no implicit paid activation. Test zero/current-version owner support honestly:
   absent protocol/storage admission is blocked, never a synthetic Project.
8. Exercise deterministic shell/confirmation/receipt components and specialized
   canvas/terminal/media wrappers with keyboard, screen reader, reduced motion,
   compact/wide layouts and native mobile. Platform-native permissions and outer
   renderer-crash recovery remain reachable. Review exact screenshots/trees;
   browser rendering is not proof of native voice, containment or release parity.

**Pass:** complete supported-view inventory has one rendering path and preserves
its existing contracts; Jev only chooses bounded presentation; SDK/Node remain the
only business boundary. No view, generated spec or ordinary answer can confirm
itself. Independent current-artifact review and reproducible contract/UI evidence
are retained. Delete superseded composition only after parity passes; rollback
restores a compatible artifact without restoring stale Node state or duplicating
work. Live evaluator/audio/native claims need separately approved L3 evidence.

## DF-28 — Independent UI lifetimes and multi-client performance

**Owners:** Node observation/admission/evaluation/worker services, SDK, client core,
Desktop/mobile hosts; **levels:** L0/L1, approved L2/L3 for real host/device claims;
**stories:** PF-28, PF-13, PF-14, PF-20, PF-21. Use the
[performance contract](./presentation-runtime.md#multi-client-admission-and-performance-contract).

1. Freeze numeric per-view/client/principal/global quotas, supported connection
   ceiling, queue/model/CPU/memory/concurrency bounds, cache expiry, cursor reset,
   control reserves and fair scheduling policy before execution. Test zero, limit
   and limit-plus-one. Multiple connections under one principal must not evade
   its allowance. Spec expansion and evaluation work count, not just socket bytes.
2. On each declared host profile, admit 1, 2 and at least 8 simultaneous clients;
   use 2x the frozen ceiling as bounded overload attempts. Keep DF-20 source state,
   worker workload and healthy traffic identical between matched baseline and
   noisy-neighbor runs. Record hardware/OS/build/schema/catalog, fixed seed/rates,
   warm-up/duration/sample counts and at least five paired runs. Simulated clients
   prove bounded service; native claims additionally need the affected real devices.
3. Independently inject a non-reading socket, withheld renderer consumption,
   reconnect/reset storm, repeated viewport changes, evaluation requests, expensive
   graph expansion, malformed/oversized patches and client process failure. Assert
   offending consumers hit bounded denial/gap/reset/termination; other clients'
   sequences, focus, queues and deadlines are preserved. Worker/provider emissions
   do not scale with subscriber count; no global lock/broadcast await stalls work.
4. Measure healthy-client reads, commit-to-visible updates and worker dispatch/
   receipt handling against matched baselines: each p95 increases by at most 10%.
   Observation-to-visible p95 remains below 250 ms Desktop / 500 ms mobile and
   focus p95 below 100 ms / 150 ms. Retain distributions, absolute values, offered
   and completed load, saturation counters and dropped/coalesced counts. Failure
   to admit the declared minimum or meet either absolute/relative bound blocks the
   profile; never lower offered load, omit missed events or change thresholds to pass.
5. Assert exact byte/record/process/cache maxima and finite release using Effect
   scopes/clocks in L0. Cancel one consumer of reused presentation work while
   another remains; the remaining consumer settles within its original budget.
   Revoke one policy, change catalog/source revisions and attempt cross-user/owner
   cache reuse: zero hidden data/evaluation export or stale action authority.
6. Crash/close/update only the owned UI fixture after a receipted durable task/turn;
   assert Node and admitted workers remain alive and progress within their leases.
   Restart UI, restore snapshots/cursors and reconcile original receipts with zero
   duplicate effects. In a separate disposable fixture crash or exhaust the capped
   presentation worker; Node control/receipts and unrelated workers remain healthy.
   Catching an exception in one process is not process-fault qualification.
7. Disconnect immediately before/after submission/confirmation commit. Preserve
   uncertain outcomes and frozen command identity; no automatic cancellation,
   reconfirmation, replay or replacement key. Pending confirmations can expire;
   rendering and opening history never activate work. UI media/drafts may stop/be
   lost and report that honestly; durable submitted history stays Node-owned.
8. Separately lose Control Node or an execution host under approved fault fixtures.
   Verify stale/unknown UI, finite worker lease/fencing and no automatic second
   authority. These cases delimit the guarantee: separate UI engines do not provide
   immunity to shared-host failure, unlimited capacity or qualified containment.

**Pass:** no cross-client correctness/authorization coupling, no UI-dependent
worker lifetime, bounded resource admission and measured healthy-path budgets on
the declared artifacts/profiles. Required transitions/receipts are exact, never
sampled away. Failure calls for admission/fairness/implementation repair, not an
unmeasured isolation claim. Keep model-disabled operation and existing DF-02/09/10/
17/18/20/22/24 checks passing; record capacity limits and independent review.

## DF-29 — Router, context, journals, queues and selective feedback

**Owners:** protocol/SDK, Node/Swarm context/evaluation/provider/message services,
Agent projections, CLI and applicable client-core/platform adapters; **levels:**
L0/L1, separately approved live provider/native L3; **stories:** PF-29, PF-17/23/24.
This is a future suite specification, not executed runtime evidence.

1. Run the same coordinator fixtures at Maia, Workspace and Project scope. Assert
   identical routing contracts but distinct grants, histories, context and budgets.
   Direct authorized Project input does not require every ancestor model hop;
   internal cross-owner follow-ups still use parent mediation. Deny sibling discovery,
   hidden names/counts and cross-owner cache/export leakage before evaluation.
2. In deterministic Effect Layers, route one supported read through the public SDK
   and built CLI. Add two independent branches, a named dependency join and a shared
   negative constraint. Delay one branch: confirmed dispatch acknowledgements and
   unrelated results remain observable before it finishes. Distinguish received,
   queued, dispatch-unconfirmed, dispatched, running and completed with actual evidence.
   An executor transport acknowledgement alone cannot claim handoff acceptance.
3. Reject invalid/oversized/deep/cyclic or scope-widening plans, unknown operations,
   stale revisions, unsupported models/effort, expired confirmation and denied export.
   Coordinator plans cannot self-register executable routers or tools. Freeze model/
   context manifests before calls; Jev sees only eligible candidates. Mandatory scope,
   approvals, failures and shared constraints survive ranking. Worker direct eval is
   denied; central setup and granted coordinator questions use one evaluation owner.
4. Feed coordinator follow-ups and worker events through their distinct lanes.
   Reuse request/branch/causation identity; never classify them as human instructions
   or approvals. Bound total branches, routing rounds, recursion, retries, time and
   cost. Duplicate or malicious internal messages cannot amplify work or spend.
5. Freeze numeric queue/call/item/byte/owner/global limits, priority rubrics, fairness,
   aging and control reserves. Exercise zero/limit/limit-plus-one, conflicting scores,
   low priority, deadline, cancellation and an abusive scope. Required controls and
   unrelated eligible work make bounded progress; scores cannot bypass admission or
   imply completion. Qualify high concurrency on declared profiles rather than claim
   "hundreds" from provider limits. Preserve existing DF-20/28 performance gates.
6. Restart between journal commit, queue checkpoint, handoff, result and feedback
   delivery. Inject duplicate/out-of-order events, gaps, lost acknowledgements,
   visibility timeout, expired leases and unknown external outcomes. Rebuild linked
   views/projections, reconcile original receipts and fence stale attempts; no
   duplicate work/spend or invented dispatch/completion. Delivery is not read/seen;
   explicit acknowledgements remain distinct. Omitted payloads stay unavailable.
7. Keep Desktop and mobile focus different; submit input then navigate, pin, edit a
   draft, close a client and deliver stale context/results. Freeze input targeting,
   enforce TTL/size/rate and recipient-scope filtering, preserve other-client focus
   and worker lifetime. No raw draft/audio export, hidden browsing history or
   transcript-retention backdoor in graphs, journals, summaries or caches. Revoke a
   source during inference and reject late reuse/write/export; do not claim erasure
   of context already received by a provider.
8. With TestClock and deterministic judgments, exercise event, deferred-time and
   relevant context triggers. Assert quiet visual updates, grouped progress, useful
   text/opt-in originating-device voice and no interruption when none is needed.
   Required approvals/failures/unknowns and owed replies remain visible/deliverable.
   Deferral expires without needing a later event; duplicate triggers do not duplicate
   messages or speech. Slow feedback/evaluation/audio never gates work or receipt
   processing. Channel preferences, generation and permission changes fence delivery.
9. Disable or fail Jev and reasoning LLM independently before/after admission and
   during recovery. Block affected new AI decisions/dispatches; keep manual controls,
   factual acknowledgements, finite lease handling and reconciliation available with
   zero evaluator calls in disabled mode. Already-admitted workers are not killed by
   evaluator loss. A later boundary needing unavailable AI waits; no hidden provider,
   paid retry, cached-score or deterministic AI fallback. Resume only after current
   policy/readiness/identity checks, without replaying unknown effects.
10. Separately admit labeled routing/context/priority/attention corpora and finite
    live budgets. Measure missed constraints, abstention, user interruption quality,
    latency, cost and declared capacity versus deterministic baselines. Mocked
    routing proves mechanics, not semantic quality or live provider compatibility.

**Pass:** all declared component and composed contracts agree through protocol →
SDK → Node → CLI and applicable clients; independent review uses exact current
artifacts. No new runtime, schema, queue implementation, throughput or live-model
quality is claimed by these specifications. Record blocked/missing capability and
recovery owners instead of weakening acceptance or silently substituting a model.

## Review and release reporting

For each DF suite publish **pass / fail / blocked / not implemented / not applicable**
with reason and exact capability/platform. `Not applicable` requires a declared
scope decision; it cannot hide a required PF acceptance or missing remote/audio
evidence. Independent authority and UX review must use current evidence, not a
previous artifact's pass. Any edit invalidating checks triggers reruns.

A release report includes the PF-to-DF coverage matrix, each reproducible command,
failures/recovery owners, redacted evidence paths, migration rollback proof,
cleanup and actual user sign-off. Only then remove that completed slice from the
remaining roadmap; retain its specs and regression suites.
