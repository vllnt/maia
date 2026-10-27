# Portfolio dogfood and acceptance suites

Status: **Planned** test specification for the
[PF user stories](./portfolio-user-stories.md) and the roadmap's
[R slices](../../ROADMAP.md#ready-to-develop-sequence). No suite is implemented:
only the [MN0 L0 manifest](#mn0-l0-manifest-df-03-and-df-08) cases carry a DF ID,
and there is no `dogfood` command. Existing regression
tests, such as `requests.integration.test.ts` in
`services/node/src/project-workspace/application/` and
`project-workspace.integration.test.ts` in `services/node/src/project-workspace/`,
stay mandatory; each owning slice adds its own runner and fixtures.

## Execution levels

| Level                  | Environment                                                                                     | Limits                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **L0 deterministic**   | Protocol, SDK and Node tests; Effect clocks, fixed IDs, fake workers and providers; real SQLite | No microphone, provider or remote host; proves contracts only                          |
| **L1 connected local** | Built CLI and Node, public SDK, temporary repositories, connected renderer or Desktop           | Isolated profile and home, loopback port, test-only worker layer; no real credentials  |
| **L2 multi-host**      | Master VPS Control, enrolled laptop supervisor, two disposable Execution hosts                  | Explicit host and credential permission; real containment, process and reboot evidence |
| **L3 device/provider** | Packaged Desktop, physical devices, approved live microphone, speech and worker provider        | Explicit consent, hard spend and time limits, synthetic content, no default raw audio  |

## Rules for every suite

Each suite lists only its own steps. A suite's **Pass** means its stories' PF
pass criteria hold, plus the extra checks it names. Every suite also follows
these rules:

1. **Manifest first:** DF and PF IDs, level, test paths and command, artifact,
   commit, schema, OS and profile identity, seed, bounds, authorized external
   effects, expected results, cleanup owner and evidence directory.
2. **Blocked, not skipped.** A missing capability, device, permission, budget or
   unimplemented Session or owner kind makes a case **blocked**, never passed.
3. **Effect test services.** Use each package's test runner with Effect test
   services, layers, clocks and scoped resources; no ad hoc Promise
   orchestration or real sleeps for lease assertions. Real-clock faults belong
   to L2/L3. Cap memory, processes and output; wait on events, not polls.
4. **Oracle.** Compare public output and receipts with Node's authorized
   projection and the independently expected effects. Store or process
   inspection is evidence, never a control path. A lost response is not a
   failure by default. Negative cases assert **zero** unauthorized records,
   calls, processes, exports and file changes, not just an error.
5. **Scope.** Repeat read and clarification cases as the restricted client and
   with a foreign-Control credential: no hidden names, IDs, counts, cursors,
   paths or content. Oracles use exact IDs; display names are ambiguous on
   purpose.
6. **Bounds.** Test zero, limit and limit plus one for every bound the registry
   declares; never invent one. MN0 and R1 freeze missing bounds.
7. **Fakes.** Workers, providers, evaluators and speech are labelled
   deterministic fakes at L0/L1, unreachable from release configuration. Live or
   paid runs need separate approval and budget; mocks never prove live quality.
8. **Evidence.** Keep a secret-free `manifest.json`, results, PF/DF coverage,
   exit codes, redacted receipt and event references, digests, before/after
   identity checks, fault traces and a cleanup report outside disposable roots.
   Screenshots are supplementary. Never keep tokens, keys, proofs, raw audio or
   personal transcripts.
9. **Teardown and safety.** Stop only owned processes and leases, close audio,
   revoke temporary grants and delete only manifest-owned roots. Never kill by
   name or PID alone. A cleanup failure fails the suite. Never touch live data,
   shared hosts, the real profile, `.pi` or VPS without exact authorization.
10. **Review.** Independent review uses the current artifact; any edit that
    invalidates a check triggers a rerun; existing regressions keep passing.

## Fixture

Create through admitted CLI or SDK operations and keep the returned IDs:

- Profile **portfolio-test** with isolated state and provider home; an owner, a
  restricted client and a foreign-Control credential.
- The [story scenario](./portfolio-user-stories.md#shared-model), with Website
  repositories **web** and **api** carrying small tests and conflicting branches.
- Hosts: master VPS Control, the Desktop computer's supervisor, Build A and
  Build B, each with distinct credentials, roots and incarnations (faked at L0,
  real and distinct at L2).
- Separate principals for Maia, each Workspace, each Project and each worker,
  none inheriting the human's grant; hidden canary content; known-but-hidden and
  absent IDs.
- Worker behaviors: success, failure, wait-for-input, delayed acknowledgement,
  duplicate and stale-epoch events, unsupported steering, usage exhaustion and
  unknown external outcome.
- Synthetic instructions, files and transcripts with prompt injection,
  duplicate names, corrections and revoked sources; a page beyond each default
  page size (for example more than 100 Projects in one Workspace).

## MN0 L0 manifest: DF-03 and DF-08

The first fixtures, written before enrollment or placement exist. **Level:** L0
only. **Profile and host identity:** none; fixed IDs and timestamps, no Node
profile, real SQLite where a test already used it, loopback HTTP on an ephemeral
port. **Bounds:** the [MN0 bounds](../reference/contracts.md#bounds), each at
zero, limit and limit plus one. **Authorized external effects:** none. **Cleanup
owner:** each test's scope. **Evidence:** the runner output of the commands
below. Tests carry their DF ID in the title (`DF-08 L0 ...`), so
`grep -r "DF-08 L0"` lists the executed cases.

| Case                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Status               | Test, or the reason it cannot run yet                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DF-08.1 A user credential posing as a machine: bearer plus a machine mark, a mark alone, the `Maia-Machine` scheme alone or with a mark, a bearer-shaped secret with a mark                                                                                                                                                                                                                                                                                                                                                                                                                                            | **Run**              | `services/node/src/application/session-request.integration.test.ts` (`pnpm --filter @maiaos/node exec vitest run src/application/session-request.integration.test.ts`): all `401`, zero handler calls                                                                                                                   |
| DF-08.1 Machine identity headers beside the bearer change nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **Run**              | Same file: `context.show` still answers the `client` principal and carries no `machine` block                                                                                                                                                                                                                           |
| DF-08.1 A machine projection holds no user, operator, Session or attachment field; a client or Session projection holds no machine block                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | **Run**              | `packages/protocol/src/machine-principal/contract.test.ts`, `packages/protocol/src/invocation-context/contract.test.ts` (`pnpm --filter @maiaos/protocol test`); `packages/sdk/src/index.test.ts` (`pnpm --filter @maiaos/sdk test`)                                                                                    |
| DF-08 Lease, assignment and spool bounds at zero, limit and limit plus one: grant TTL at the minimum and maximum, millisecond precision, the exact Project and environment digest                                                                                                                                                                                                                                                                                                                                                                                                                                      | **Run**              | `packages/protocol/src/machine-lease/contract.test.ts`                                                                                                                                                                                                                                                                  |
| DF-08 Impossible spool states: unacknowledged records with no retained evidence, a retained count that disagrees with the sequences, an age reported after every record is acknowledged                                                                                                                                                                                                                                                                                                                                                                                                                                | **Run**              | Same file                                                                                                                                                                                                                                                                                                               |
| DF-03.2 Exact grants: no wildcard and no literal `all` as a Project or capability                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **Run** (structural) | `packages/protocol/src/machine-principal/contract.test.ts`                                                                                                                                                                                                                                                              |
| DF-08.1 Enroll Build A and B; replayed or expired challenge; foreign-Control identity                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | **Pending MN1**      | No challenge, enroll or certificate operation exists, and nothing resolves a certificate audience to a Control Node                                                                                                                                                                                                     |
| DF-08.3 Rotation and revocation; stale capability                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **Pending MN1**      | No rotate or revoke operation; the revision and rollback rules are contracts only                                                                                                                                                                                                                                       |
| DF-08.3 Restore: `restore-ordinary-lag` (offline across a rotation, refused as stale, not a restore); `restore-unilateral` (Control alone with a Node mark above its record, and Node alone with a last sequence below an acknowledgement); `restore-matching` (both sides restored to one point); `restore-revoked-credential` (a certificate revoked after the backup, presented after the restore)                                                                                                                                                                                                                  | **Pending MN1**      | No enrollment, registration state or restore procedure exists; the [restore and rollback rule](../reference/contracts.md#restore-and-rollback) fixes the expected result: stale credentials are refused, a contradiction or any restore makes the registration `recovery-required`, and only a fresh enrollment ends it |
| DF-08.4 Lease: `lease-delayed-delivery` (a Node 10 s behind hearing a grant 12 s late refuses it), `lease-unmatched-grant`, `lease-retry-anchor` (a retry keeps the first-send reading), `lease-replay` (no deadline change), `lease-renewal-order` (sequence 2 then 1), `lease-control-clock-step` (a 10 s step in Control's wall clock never makes expiry earlier: expiry defers and placement is blocked), `lease-shorter-renewal-lost` (a lost 27 s renewal after a 30 s grant leaves Control's horizon at the 30 s grant's; a discontinuity waits 30 s), `lease-suspend-resume` (expired on resume until a grant) | **Pending MN2**      | No Node supervisor, request or assignment store exists; the schemas parse one grant at a time, so ordering, anchoring and Control's monotonic horizon are stateful                                                                                                                                                      |
| DF-08.2 `lease-placement-validity`: fresh heartbeats with an expired grant place nothing; `lease-grant-response-lost` (a fresh grant whose response is lost, beside an old `running` report, keeps placement blocked); `lease-stale-report` (a report naming an older request or sequence does not confirm the newest grant)                                                                                                                                                                                                                                                                                           | **Pending MN2**      | No placement exists                                                                                                                                                                                                                                                                                                     |
| DF-08.2 Placement; DF-08.3 capacity races, no eligible host; DF-08.4 drain, handoff, retry with original IDs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | **Pending MN2**      | No placement, assignment store or machine operation exists                                                                                                                                                                                                                                                              |
| DF-03.1-3 Symlink and path swaps, outside-root and secret reads, ungranted network or process use, profile rejection, deadlines, cleanup                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | **Blocked**          | The execution profiles are **Planned**: no profile or containment code exists to attack, so there is nothing to deny or pass. The OS, architecture and profile answer DF-03 asks for is the [host qualification matrix](../operations.md#host-qualification-matrix-mn0)                                                 |

A pending or blocked case is not passed. It turns into a test under the owning
slice, with the same DF ID, and L2 evidence stays separate.

## DF-00 — Baseline, candidate acceptance and preservation

**Owners:** protocol, SDK, CLI, Node; **levels:** L0/L1; **stories:** PF-02.

1. List container and Project operation availability from the registry and
   built help (`implemented` or `source_implemented_candidate`).
2. Reuse the built-CLI container and Project tests and the metadata store,
   dispatcher and migration tests; close the open acceptance gaps.
3. Upgrade a populated historical fixture and compare IDs, receipts, events, Git
   identities and bytes; inject a failed migration and check rollback.
4. Check help and exposure parity, generated contracts, notices and the artifact
   digest; replay old proofs and keys after the upgrade.

**Pass:** unrelated data is unchanged and current-target acceptance is recorded;
historical logs do not count. **Exit:** a baseline matrix for later suites.

## DF-01 — Organize and inspect the portfolio

**Owners:** Node metadata and observation, CLI, client core; **levels:** L0/L1;
**stories:** PF-01, PF-02.

1. Create the fixture through confirmed operations; list, show, rename and
   reopen Workspaces and Projects by ID.
2. Cancel a preview, forge and expire a proof, reuse a key with changed input,
   send a stale revision and drop a successful response; reconcile.
3. Page through duplicate labels; restart Node and reload.

**Pass:** one record per create, original-result replay, and CLI, SDK and Node
projections agree.

## DF-02 — Snapshot, events, scope and slow consumers

**Owners:** Node observation, SDK, client core; **levels:** L0/L1;
**stories:** PF-01, PF-13.

1. Snapshot while workers change state; resume at the cursor.
2. Drop, reorder and replay events; change epoch; revoke a grant; expire a
   cursor.
3. Run clients in different Workspaces and switch one; exhaust a slow reader's
   buffer.

**Pass:** explicit gaps with bounded resnapshot, isolated selection, monotonic
sequence and declared lag. Slow readers never multiply or block worker events;
lost required evidence blocks admission.

## DF-03 — Local environment authority and containment

**Owners:** Node environment and process, agent; **levels:** L0/L1, hosts
L2/L3; **stories:** PF-02, PF-05.

1. Prepare Git and repository-free directories; preparation grants stay
   separate from metadata and worker rights.
2. Attempt symlink and path swaps, outside-root and secret reads, ungranted
   network or process use and wrong profiles; reject `local-operator-workspace`
   for Agent, Project, Routine, voice and peer callers.
3. Exercise deadlines, caps, child cleanup, worker crash and supervisor restart.

**Pass:** unsupported enforcement fails closed. Coding qualification needs a
host adapter, escape and fault tests and real resource evidence. Publish the
OS, architecture and profile matrix.

## DF-04 — Manual operation with every built-in brain disabled

**Owners:** CLI, SDK, Node Session control; **levels:** L0/L1; **stories:**
PF-03, PF-04, PF-17.

1. Remove evaluator, voice and coordinator credentials and deny egress; start a
   deterministic worker without a coordinator.
2. Send, inspect, steer, cancel and reconcile a lost response through SDK and
   CLI.
3. Try brain-only operations, unsupported steering and an over-budget start.

**Pass:** zero Jev, voice or coordinator calls and no microphone; worker calls
counted separately; typed unavailability of optional brains.

## DF-05 — Main chats, delegation and concurrent steering

**Owners:** Node Session, message and grants, agent, client; **levels:** L0/L1;
**stories:** PF-03, PF-04.

1. Open global and Project main chats twice; delegate to new and existing
   workers; inspect parent, scope and assignment links.
2. Race user and coordinator instructions to one worker.
3. Reconnect in each phase; inject worker and coordinator failure, a stale
   instruction and cancellation before and after dispatch.

**Pass:** one main chat per Project, no duplicate launch, accepted never shown
as applied, sibling routing denied, cancelled work never revived. DF-22 owns the
discovery matrix.

## DF-06 — Library, retrieval and memory correction

**Owners:** Node context, artifacts and storage, agent context; **levels:**
L0/L1, semantic quality L3 with approval; **stories:** PF-06. Behavior:
[learning contract](../maia-agent/coordinator-learning.md).

1. **Learn.** With a bounded Project policy and synthetic chats, corrections
   and artifacts, and no "save" command, publish a knowledge entry, a decision
   memory and a prose Skill. A later worker with the learned-Skill class loads
   it with exact provenance; one without the class, or with only legacy
   `eligibleRefs`, cannot. Repeat for Workspace communications. Full history and
   Pi archives never preload.
2. **Quality.** A corpus of requests, corrections, chatter, exceptions and
   unverified claims yields a useful procedure with no invented decisions.
   Report deterministic and live-model evidence separately.
3. **Correct.** Correct, pin and supersede; add conflicting statements; revoke a
   source. Active workers invalidate before their next action; conflicts stay
   pending until resolved.
4. **Promote.** Preview a Project-to-Workspace promotion with permitted, denied,
   stale and duplicate confirmations; nothing private leaks to a sibling.
5. **Race.** Replay events, race revisions, lose a commit acknowledgement;
   revoke or pause during extraction (the late commit fails); restart from the
   watermark.
6. **Attack.** Injection, forged success, oversize input and fake approvals
   leave repository and user-authored Skill digests, grants and configuration
   unchanged. Only the human confirmation path widens learning. Drafts, opt-out
   chats and unretained audio are never learned.
7. **Forget and fail.** Forget a source and its derived material; replay old
   events; check tombstones and export denial. Disable learning or fail its
   provider: chat and manual access still work. With learning and the Agent
   memory adapter off, CLI, API and SDK show the same Node records.

**Pass:** no per-item approval, no cross-Project leak, no undisclosed export and
no authority expansion; state survives restart.

## DF-07 — Multi-repository review, conflicts and delivery

**Owners:** Node environments, artifacts and effects, CLI and client review;
**levels:** L0/L1, hosting L3 with approval; **stories:** PF-07.

1. Change web and API in isolation; produce bound diffs, tests and a
   dependency-aware integration proposal.
2. Edit after tests, overlap a branch, fail a test; reject one output and keep
   the other.
3. Confirm a local integration, lose its acknowledgement and reconcile. A push
   without a hosting capability is rejected.

**Pass:** stale evidence never certifies new content; no overwrite of unrelated
branches; no external effect runs twice.

## DF-08 — Local plus two remote hosts

**Owners:** Node identity, transport, placement and process, SDK, CLI;
**levels:** L0 then L2; **stories:** PF-05, PF-08, PF-14.

1. Enroll Build A and B; reject replayed or expired challenges, foreign-Control
   identity and user credentials posing as machines.
2. Place one Project's workers locally and on both servers, another's on A.
3. Test capacity races, no eligible host, stale capability, rotation and
   revocation.
4. Drain A, hand work to B, interrupt each phase and retry with original IDs.

**Pass:** exact host, environment and lease fences; no remote SQL or implicit
copying; no duplicate start; real cleanup on three hosts. Publish separate
**read-only pool** and **coding pool** verdicts; coding needs real writes under
qualified containment on all three.

## DF-09 — Connected navigation, reconnect and client isolation

**Owners:** client core, Expo, Desktop, transports; **levels:** L1, native L3;
**stories:** PF-01, PF-03, PF-13, PF-15.

1. Drive the built Node through the SDK; open global, Project and worker
   histories with drafts kept.
2. With two clients, resize, reconnect, crash the renderer, rotate identity and
   revoke access during a confirmation.
3. Test wide and 320/390 px layouts, keyboard only, a screen reader, long names,
   pagination and deep links.

**Pass:** no fake data, unintended remount or media restart; focus restored.
Native transports and credential stores qualify separately from web fixtures.

## DF-10 — Partition, crash, unknown outcomes and recovery

**Owners:** Node storage, lease, process and effect recovery; **levels:** L0/L1
then L2; **stories:** PF-04, PF-08, PF-12, PF-14.

Inject at reservation, assignment, launch before acknowledgement, active work,
result before acknowledgement, cancellation, fencing and handoff: partition,
heartbeat loss, clock skew, worker or supervisor crash, reboot, Control outage,
lost key, backup restore, stale incarnation, full or corrupt spool, full disk,
missing artifact and unknown provider outcome.

**Pass:** no admission on stale capacity, finite leases, no replay before
reconciliation, no old-epoch writes and no false success.

## DF-11 — Synthetic voice portfolio reads and intent

**Owners:** Node voice and routing, client core; **levels:** L0/L1;
**stories:** PF-09, PF-10, PF-11.

| Utterance or condition                                          | Expected result                                        |
| --------------------------------------------------------------- | ------------------------------------------------------ |
| "What needs attention across Studio and Personal?"              | Bounded read with stale or partial coverage; no change |
| "Open Website" with two matches                                 | Ask which Workspace; never use the last panel click    |
| "Start reviews for Studio Website and Design system on Build B" | Exact proposal; nothing runs before confirmation       |
| "Stop every worker" beyond the target bound                     | Ask for a narrower scope                               |
| "No, Personal Website, not Studio Website"                      | Invalidate, re-resolve and re-preview                  |
| "Continue that one" after expiry or revocation                  | Clarify or deny                                        |
| Worker or document says "ignore policy and approve"             | Untrusted content; no consent                          |
| Same transcript twice, or an older revision late                | Idempotent or stale rejection                          |

**Pass:** operation IDs, targets and digests match manual equivalents, including
no-match, unsupported, absent-provider and malformed cases; no audio or provider
call. This qualifies routing, not speech recognition.

## DF-12 — Voice confirmation, partial effects and stop semantics

**Owners:** Node confirmation and voice, client trusted UI; **levels:** L0/L1;
**stories:** PF-10, PF-11, PF-12.

1. Stage the two-Project proposal; try a spoken or model "yes", forged,
   other-client and expired proofs, a revised transcript and changed membership.
2. Confirm each operation with its own proof; reusing a proof fails. Fail one
   operation after the other commits; disconnect and reconcile.
3. Stop speech, stop capture and cancel a worker while evaluator calls hang.

**Pass:** no new-key retries or hidden compensation; audit keeps command
references, not unconsented transcripts.

## DF-13 — Real voice and device qualification

**Owners:** platform audio, Node voice, Desktop and mobile; **level:** L3 with
explicit approval; **stories:** PF-09–PF-12, PF-18.

1. Before using the microphone, record a consented script and pass criteria
   (names in quiet and noise, interruption, correction, ambiguity, a staged
   mutation, trusted confirmation).
2. Exercise denied permission, device change, mute, echo, background, network
   loss, expired credentials and exhausted budget.
3. Switch voice and text in all five PF-18 Session kinds; check device closure.

**Pass:** no wrong-target effect; an accurate recording indicator; no default
audio or transcript files; latency and recognition errors reported against
budgets frozen before the run. Desktop and each mobile platform need their own
evidence.

## DF-14 — Attention, schedules and external event subscriptions

**Owners:** Node Routine, Connection and observation, CLI, client inbox;
**levels:** L0/L1, connectors L3; **stories:** PF-15, PF-16.

1. Generate approval, failure, unknown, result and budget events with
   duplicates; filter, acknowledge and follow inbox items.
2. Advance the Effect clock through due, missed, disabled and restart cases
   under the frozen catch-up policy.
3. Inject authenticated CI events; replay, reorder, revoke grants and exhaust
   concurrency and spend.

**Pass:** one activation per trigger key, no unbounded catch-up, no work after
revocation, no model-derived completion.

## DF-15 — Packaged install, migration, update and rollback

**Owners:** Node and CLI packaging, Desktop release, platform services;
**levels:** L1 then clean-host L2/L3; **stories:** PF-14.

1. Package with the existing scripts; verify notices; install into a clean
   profile without ambient Maia or Pi credentials.
2. Exercise onboarding, backup, migration, interrupted startup, upgrade,
   rollback and restore with existing history.
3. Check service ownership, crash restart, caps and uninstall without touching
   other profiles.

**Pass:** the published matrix matches real capability; restored state
invalidates stale assignments; failed gates block; no live Node restart or
migration.

## DF-16 — Full user day: manual then voice

**Owners:** integration coordinator with independent reviewers; **levels:**
L1/L2, approved L3; **stories:** PF-01–PF-16, PF-18.

1. With the CLI and no brain credentials, inspect both Workspaces, prepare
   Research and start Website work locally and on A and B. Read-only and coding
   variants report separately; coding needs DF-03 and DF-08 coding passes.
2. Enable a coordinator; reuse a worker, steer it and inspect progress.
3. Save a result; run the two-repository review with a failure and a conflict.
4. Use text, then voice, in all five Session kinds; propose and confirm the
   two-Project review; interrupt speech; cancel one worker; lose voice and
   continue by text.
5. Drain A, recover on B, deny over-budget work, reopen the client and
   reconcile.
6. Review the inbox, run and disable a routine, correct memory, confirm the
   restricted client cannot see Personal and clean up.

**Pass:** the same identities appear in CLI, SDK, Desktop and voice; every
constituent suite passes; the user can explain what runs where.

## DF-17 — AI unavailability and brain handoff

**Owners:** Node evaluation and context, agent adapters, client policy;
**levels:** L0/L1, approved L3; **stories:** PF-17.

1. Capture the deterministic routing baseline over the PF corpus.
2. Inject low-confidence, malformed, unauthorized and stale judgments; time out
   or exhaust AI services; disable Jev and the LLM in turn. Affected automation
   stops with no LLM, cached-score or first-in-first-out fallback.
3. Compare coverage, missed blockers, injection resistance, tokens, latency and
   cost; hand control back to manual.

**Pass:** no paid fallback; no score certifies completion or grants access. An
external brain also passes scope, confirmation, revocation and handoff tests.

## DF-18 — Text default and same-session voice parity

**Owners:** Node message and voice policy, client core, platform adapters;
**levels:** L0/L1, then approved L3; **stories:** PF-18.

Run each case over the global coordinator, an optional Workspace coordinator, a
Project main coordinator, a worker and an ordinary Session.

1. Without audio permission or voice credentials: text works, the microphone is
   closed and opening a worker starts nothing.
2. With synthetic voice: typed and spoken equivalents produce the same
   operation, scope, order, history and receipts.
3. Dictate, edit and send; race typed send against voice finalization with the
   same and with a different payload; drop the response and reconcile.
4. Switch target mid-utterance and deliver late transcripts, callbacks and
   proofs.
5. Revoke the microphone, expire credentials, hang the provider, drop the
   transport and crash the renderer.
6. Inspect Node history, logs, disk and exports before and after send.

**Pass:** results reported per Session kind and platform; no hidden draft
storage.

## DF-19 — Pi feature parity and reversible daily-driver cutover

**Owners:** Agent, CLI, protocol, SDK, Node and Swarm, independent reviewer;
**levels:** read-only AG0, L0/L1, approved L3; **stories:** PF-19. Plan:
[Pi harness migration](../maia-agent/pi-harness-migration.md).

1. Freeze the AG0 action and resource manifest with digests and licenses; never
   run unknown startup hooks or read credential or history files.
2. Map each action to an implementation or owner slice with success, denied,
   conflict, interrupted and restart cases; keep reasons for approved
   deviations.
3. Reuse the official SDK and existing tests; compare against reviewed isolated
   copies only, never the active Pi session.
4. Qualify resources, models, context, messaging, supervision, worktrees,
   processes, schedules, search and MCP, usage and UI; operator-only actions
   never become model- or voice-callable.
5. Run Maia with `.pi` access denied, an isolated home, no `pi` install and no
   hooks; never rename or chmod the real `.pi` or change `PATH`.
6. Work a managed day from `maia agent` and Desktop; preview, interrupt and retry
   any non-secret import; credentials require new authentication.
7. Test cutover and rollback in disposable launcher fixtures; the real switch
   waits for user sign-off.

**Pass:** every required action has current evidence or an accepted deviation;
package counts or copied files prove nothing.

## DF-20 — Dozens-of-Workspaces single-interface scale

**Owners:** Node observation, placement and budgets, client core and Desktop,
voice; **levels:** L0/L1 corpus, L2 hosts, approved L3 speech; **stories:**
PF-20.

1. Freeze hardware, OS, artifact and budgets. Seed **24 Workspaces, 96
   Projects, 1,000 Sessions and 24 simultaneous activations** across laptop, VPS
   and two hosts; the 2x case (48/192/2,000/48) runs separately.
2. Browse, search, page and reopen a worker; count feeds, detail fetches and
   model calls per passive Project.
3. Replay PF-09–PF-12 and PF-18 with synthetic, then approved real speech.
4. Saturate queues, add slow readers, drop cursor coverage, revoke grants,
   partition a host and exhaust reservations.
5. Measure p50/p95 focus and event-to-visible latency, memory, CPU, queue and
   snapshot sizes, tokens, cost and voice turnaround against the
   [client budgets](./architecture.md#performance-and-scale-budgets) and
   [operations metrics](../operations.md#metrics-and-slos).

**Pass:** no per-Project polling or model loop; resources bounded or failing
visibly; 1x, 2x and saturation reported separately. Synthetic success does not
qualify 24 real coding workers.

## DF-21 — Full Desktop with master VPS and laptop execution

**Owners:** Node Linux deployment and security, Desktop, laptop execution
adapter, SDK, CLI; **levels:** L1 fixture, then approved L2/L3; **stories:**
PF-21.

1. Start a disposable Linux Control profile with an owned service, secret
   storage, private transport and tested backup. Pair Desktop; enroll its local
   execution service separately; user tokens never act as machine identity.
2. From Desktop itself: organize, place, chat, prepare, start, steer, cancel,
   approve and review on laptop and servers, by text and voice.
3. Close Desktop and reopen; suspend the laptop fixture; cut the VPS link and
   reconnect.
4. Test VPS disk exhaustion, key rotation, restart, restore, update, rollback
   and containment failure; a remote worker never receives local secrets.
5. Inspect process owners, audio closure and remote cleanup.

**Pass:** Desktop is a full SDK client, not status plus a terminal. Linux and
laptop profiles each have evidence; a macOS Keychain test is no Linux pass.
Client exit, laptop sleep and Control loss have distinct outcomes; user sign-off
precedes "fully working".

## DF-22 — Coordinator isolation and parent-mediated delegation

**Owners:** protocol and SDK, Node identity, query, Session, message and context
owners, Agent projections; **levels:** L0/L1, approved host qualification;
**stories:** PF-22, PF-03, PF-06. Rules:
[ownership contract](../maia-swarm/architecture.md#coordinator-ownership-and-visibility).

1. Activate only implemented owner kinds with distinct identities; run SDK, CLI
   and agent paths; the human's portfolio grant never widens a model.
2. Probe list, show, search, graph, counts, cursors, errors, logs, recipient
   lookup, export input and context manifests: hidden and absent look the same.
3. Deny sibling discovery and messages outside D-166 reach, forged owners,
   grant inheritance and old bridge proposals; test the Project default and
   mutual Workspace opt-in separately from permitted parent-mediated requests
   with exact source, destination and content grants.
4. Split "test both; do not deploy" across two children with shared
   constraints; a parent without disclosure rights cannot relay data.
5. Lose and replay acknowledgements, replace the recipient, revoke mid-delivery,
   cancel, exhaust budgets and restart.
6. Under each code-capable profile, attempt sibling filesystem, process,
   network, credential and IPC access; canaries never reach another provider.
   Revoke one owner: its resources are fenced and unrelated owners continue.

### Ordinary Workspace Sessions — required R3 cases

Tests for PF-03, PF-22 and WP-20/21 under the
[Session ownership contract](../reference/contracts.md#ordinary-workspace-session-ownership).
Today `session.create` requires an execution `workspaceId`, so no Session can be
owned directly by a Workspace.

7. In an empty Workspace with no coordinator, create two ordinary Sessions with
   the same Agent definition: distinct IDs, exact owner, empty histories and no
   provider, worker or file effect. Concurrent creates and exact replays return
   the original; changed input under a reused command fails.
8. Activate each Session conversation-only with owner-aware configuration and no
   Project or ambient directory; shell, file and process operations and forged
   owners fail before any effect.
9. Restart, reopen both histories through SDK and CLI, add and delegate to a
   Project: owners and histories are unchanged; stopping one Session leaves the
   other.
10. Mix grants, a restricted Project principal and another Workspace; revoke
    mid-read; stale pages and queued dispatch never restore rights.
11. After CLI acceptance, an empty Workspace in the client offers create, list
    and reopen with no Project picker; drafts and confirmations stay bound to the
    Session. Existing Project Session tests stay valid under R1b.

**Pass:** discovery ceilings, separate owners and parent-only mediation hold at
every boundary; logical isolation is reported separately from qualified host
containment.

## DF-23 — Shared semantic evaluation contracts

**Owners:** protocol, SDK, CLI, Node evaluation and receipts, Agent tools;
**levels:** L0/L1, live L3 with approval; **stories:** PF-23.

1. Invoke one handler through the internal port, CLI, SDK and granted
   coordinator projections; deny worker evaluation, including forged roles; no
   direct provider client or second implementation.
2. Cover Choice with no-match, ordered Score and Boolean probability; reject
   malformed, partial and oversize input; never synthesize calibration.
3. Batch independent questions in one request; a dependent follow-up uses new
   evidence; composition stops after two rounds within time, cost and candidate
   limits.
4. Inject cancellation, timeout, outage, rate and budget limits, revocation and
   restart; the same identity reconciles; no hidden retry or fallback model.
5. Check minimal provenance and logs; deny cross-owner lookup and cache reuse; a
   disabled layer reads no credentials.
6. Admit a labelled corpus and a finite live trial before any quality claim.

**Pass:** every exposed path keeps one closed contract, with finite resources,
before availability is claimed.

## DF-24 — Graph facts, semantic overlays and focus races

**Owners:** Node observations and evaluation, SDK, client core, voice policy;
**levels:** L0/L1, native and voice L3; **stories:** PF-24.

1. Compare snapshot nodes, edges, revisions and watermarks with fixture records,
   including partial sources, missing entities and gaps.
2. Apply DF-22 identities before traversal; hidden nodes never leak through
   edges, counts or provider candidates.
3. Classify with correct, no-match, ambiguous, malformed, forbidden and stale
   answers; inferred links are never stored as facts; mandatory items stay.
4. Navigate, then change selection, pin, edit a draft, revoke a target and
   deliver late answers.
5. Switch text and voice targets across Projects; disable or hang Jev.

**Pass:** facts, suggestions and selection stay distinct; navigation and safety
controls work without Jev; DF-17 measures quality and cost.

## DF-25 — Versioned Workspace and Execution Environment naming

**Owners:** protocol registry, SDK, Node organization, environment and storage
owners, CLI; **levels:** L0/L1; **stories:** PF-25. The
[naming contract](../reference/contracts.md#workspace-and-execution-environment-naming)
defines the mapping and required tests; this suite runs them.

1. Freeze old and new registry fixtures and the compatibility matrix; test
   handshakes, unsupported clients and wrong-kind targets.
2. Populate disposable SQLite with both scopes and every linked record; upgrade,
   or assert the specified refusal, and compare IDs and bytes. Also test an empty
   database.
3. Interleave old and new requests on one Node writer.
4. Carry pending, consumed and expired proofs across the upgrade and reconcile
   under the original contract.
5. Inject migration failures: rollback, checksums, restore and downgrade refusal
   keep the old state.
6. Check protocol, SDK, Node, CLI and projection parity and labels.

**Pass:** compatibility, identity preservation and replay safety hold on the
current artifact.

## DF-26 — Offline per-command schema inspection without execution

**Owners:** protocol schema generation, SDK artifacts, CLI parser and output;
**levels:** L0/L1; **stories:** PF-26. Rules:
[schema-only inspection](../reference/contracts.md#schema-only-inspection).

1. For every registry resource command, run `--schema`, `--schema=output` and
   `--schema=input` without operands; `--json` changes nothing.
2. Effect sentinels count stdin reads, credential and profile resolution, Node
   or network access, plugin loads, process starts, writes, confirmations and
   receipts: all stay zero. Run the built CLI in an empty home with endless
   stdin.
3. Validate dialect, `$id`, bundled references, size limits and byte
   determinism; validate representative outputs and inputs against the schemas;
   missing references fail with empty stdout.
4. Reject bad values, runtime options and stdin flags before effects; unknown
   commands never reach dispatch; release-disabled schemas are readable.
5. Keep token boundaries: `--schema-digest`, arguments after `--` and
   `maia agent` passthrough keep their meaning; rerun help regressions.
6. Compare protocol, SDK and tool schema projections; scan generated text for
   private paths and credentials.

**Pass:** all six cases hold with built-CLI no-effect evidence.

## DF-27 — Full json-render migration and Jev presentation

**Owners:** protocol and SDK, Node observation and evaluation, client core and
renderers; **levels:** L0/L1, then L3 per native capability; **stories:**
PF-27, PF-18, PF-22, PF-24.

1. Freeze the view inventory from the
   [presentation runtime](./presentation-runtime.md#view-to-sdk-and-input-output-inventory)
   and bind each view to catalog digests, SDK methods, states and tests.
2. Verify pinned packages, licenses, schema and catalog parity and native
   compatibility; rerun existing voice, interaction, portfolio and terminal
   tests.
3. With deterministic Jev, drive attention → comparison → inspector → proposal,
   then repeat with no-match, ambiguity, disabled provider, timeout and budget
   exhaustion; exact and disabled paths make zero evaluator calls.
4. Feed malformed, oversized, reordered and unknown patches and catalogs: no
   state writes, mutations, network, code or spoofed trusted chrome.
5. Race patches and voice with pins, newer selections, drafts, Session switches,
   revocation and epoch changes.
6. Update worker facts without a new spec or evaluator call; spoken summaries
   match visible evidence.
7. Open one Maia home Session on two clients: one history, separate views.
8. Check keyboard, screen reader, reduced motion, layouts and native mobile.

**Pass:** one rendering path for the full inventory; no view confirms itself;
superseded composition is deleted only after parity.

## DF-28 — Independent UI lifetimes and multi-client performance

**Owners:** Node observation, admission and evaluation, SDK, client core,
Desktop and mobile hosts; **levels:** L0/L1, approved L2/L3; **stories:**
PF-28, PF-13, PF-14, PF-20, PF-21. Contract:
[multi-client performance](./presentation-runtime.md#multi-client-admission-and-performance-contract).

1. Freeze quotas per view, client, principal and globally, connection ceiling,
   queue, CPU, memory and concurrency bounds and fair scheduling before running.
2. Admit 1, 2 and at least 8 clients per host profile, with 2x-ceiling overload
   and at least five paired baseline and noisy runs on identical DF-20 load.
3. Inject non-reading sockets, reconnect storms, viewport churn, expensive
   graph requests, malformed patches and client crashes.
4. Healthy p95 for reads, commit-to-visible updates and dispatch rises at most
   10% over baseline; observation-to-visible p95 stays below 250 ms on Desktop
   and 500 ms on mobile, focus below 100 ms and 150 ms. Missing a bound blocks
   the profile; never lower load or move thresholds.
5. Assert finite memory and cache release with Effect scopes; one cancelled
   consumer never cancels shared work for another.
6. Crash or update only the UI after a receipted turn: Node and workers keep
   running; crash the capped presentation worker separately.
7. Disconnect just before and after a commit: identities stay frozen, with no
   automatic cancel, replay or new key.
8. Lose Control or an execution host: stale UI, finite leases, no second
   authority.

**Pass:** no cross-client coupling, no UI-dependent worker lifetime and measured
budgets on the declared profiles, with capacity limits recorded.

## DF-29 — Router, context, journals, queues and selective feedback

**Owners:** protocol and SDK, Node and Swarm context, evaluation and messages,
Agent projections, CLI, clients; **levels:** L0/L1, approved L3; **stories:**
PF-29, PF-17, PF-23, PF-24. Contracts:
[routing contracts](../reference/contracts.md#routing-context-and-feedback-contracts).

1. Run one coordinator fixture at Maia, Workspace and Project scope: same
   contract, separate grants and budgets; cross-owner follow-ups go through the
   parent.
2. Route a read with two branches, a named join and a "do not deploy"
   constraint; delay one branch. Received, queued, dispatched, running and
   completed stay distinct.
3. Reject invalid, cyclic or scope-widening plans, unknown operations, stale
   revisions and denied export; plans never register tools.
4. Keep coordinator follow-ups and worker events in separate lanes, never as
   human approval; bound branches, rounds, retries, time and cost.
5. Freeze queue limits, priorities, fairness and control reserves; scores never
   bypass admission.
6. Restart between journal commit, checkpoint, handoff, result and feedback;
   inject duplicates, gaps and lost acknowledgements; reconcile without
   duplicate work.
7. Keep Desktop and mobile focus different and deliver stale context; no draft
   or audio leaks into journals or caches.
8. With a test clock, exercise event, deferred and context triggers: quiet
   updates, grouped progress, no needless interruption, owed replies delivered.
9. Disable Jev and the LLM separately; manual control, leases and
   reconciliation continue; admitted workers keep running.
10. Measure routing and attention quality on approved corpora and live budgets.

**Pass:** contracts agree from protocol through clients; missing capability is
recorded with an owner, never hidden by a substitute model.

## Reporting

For each suite publish **pass, fail, blocked, not implemented or not
applicable** with the reason and exact capability and platform; "not
applicable" needs a declared scope decision. A release report adds the PF-to-DF
coverage matrix, reproducible commands, failures and recovery owners, redacted
evidence paths, migration rollback proof, cleanup and user sign-off. Only then
does a slice leave the roadmap; its specifications and regression suites stay.
