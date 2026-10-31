# Completed swarm slices

Completion notes moved verbatim from the [roadmap](../../ROADMAP.md), which
keeps only remaining work. They record the evidence observed when each slice
landed; nothing here was re-run for the move.

**S18a and S18b completion note (source candidate, 2 October 2026).** Each
Codex or Claude Code launch mints a 32-byte credential, keeps its SHA-256
digest, and passes it with the Node origin as `MAIA_SESSION_CREDENTIAL` and
`MAIA_NODE_ORIGIN` in the launch allow-list, never in argv; the discovery
app-server gets none. `Authorization: Maia-Session` resolves to the Session
principal while the Session holds a runtime slot and the credential is
unexpired (24 h); the launch scope revokes its own credential when it
closes, a relaunch replaces it and Node start revokes all. A `worker` reaches
`node.status`, `context.show` and its own `port.lease.*`; an `orchestrator`
also `project.guard.show` for its own Project and `session.create` of
children in its own Workspace (and, since [D-151](../decisions.md#d-151),
`session.show`, `session.start`, `turn.send`, `turn.show` and `session.stop` on its own
children); anything else is `role_denied` (HTTP 403) before any handler. On Linux the helper denies worker trees file reads
beneath the runtime directory and the auth file: the hostile target's seven
paths (direct, hard link, symbolic link, O_PATH reopen, rename out,
`/proc/self/root`) all fail, mask 0, while the `origin/main` helper lets all
seven through (mask 127); a denied path under a sticky directory such as
`/tmp` fails the launch, and files created later directly in an ancestor
such as `$HOME` are unreadable (pinned by the host checks, 21 scenarios).
macOS and the Pi workers (S23, not yet executors) have no such denial (stated in
[vendor executors](./external-executors.md#session-bound-worker-credential)).
Guards run inside the write transaction that creates, sends or leases, with
`guard_depth_exceeded`, `guard_live_children_exceeded`,
`guard_messages_per_minute_exceeded` and `guard_leases_per_session_exceeded`;
a person changes a Project's limits with `project.guard.preview` and
`project.guard.confirm` (one-time proof, compare-and-set, receipt). 100
concurrent child creates with a limit of 8 gave 8 complete Sessions and 92
`guard_live_children_exceeded`, with no Session missing its lineage, mailbox
or receipt, and a second process committing a child while a create waited
for the write lock tripped the in-transaction guard. Coding workers now reach the Node through S18c worker MCP. Gaps:
reading workers have no MCP, `session.spawn` (the Pi path, S23) is not
guarded, and Session messaging stays with S17.

**S18c completion note (source candidate, 3 October 2026,
[D-095](../decisions.md#d-095)).** Coding Codex and Claude Code Sessions
receive `maia_worker` in their launch config. The vendor starts
`maia mcp --worker` outside the tool sandbox, with the Session environment
and no secret in argv. The catalog derives exactly from the worker role,
including `session.list` scoped to its Project (D-092); missing, expired and revoked credentials fail closed. Real SQLite/loopback
MCP tests and vendor fakes cover allowed calls, refused operations and launch
configuration. No real vendor model run has verified S18c yet. A dogfood
follow-up keeps the launch working on a stock macOS PATH: missing entries and
dangling links count as absent unless the worker or another user could create
them, refusals name the PATH entry, and `session_list` defaults its cursor and
page size. A hardening follow-up ([D-104](../decisions.md#d-104)) checks
every link hop and ancestor, refuses world-writable `maia` and `node` files,
and skips unsearchable, looping and other-user-redirectable entries.

**S1 and S4b completion note (source candidate, 3 October 2026,
[D-086](../decisions.md#d-086)).** `maia mcp` sends the operator's bearer
with `x-maia-principal: coordinator`; the Node admits the coordinator tool
operations for it and answers every other one, `approval.respond`,
interaction answers and every confirmation included, with `role_denied`
before any handler (HTTP tests: a coordinator's answer and an interaction
answer refused, a person's answer reaching the handler, a mark with another
value, twice or beside a Session credential refused). A coding Codex Session
asks its questions (escalations are refused up front, D-101) and a coding
Claude Code Session's guard holds a read or edit outside its worktree and
AskUserQuestion; the Node keeps
each request (`approval.list`, `show`, `respond`, migration 54) bound to its
Session, turn and a digest of the exact command, patch, tool call or
question, shows it as an `approval_request` item and `approval_pending` or
`question` attention, and resumes the worker with a person's decision.
Expiry (10 minutes), a stop, a turn's end and a Node restart deny with a Node
receipt. Fakes cover approve, approve for the Session, deny, answer,
expiry, stop and turn end while pending, replay and a changed digest. One
real Codex 0.160 coding Session asked to write outside its worktree; `maia
approve` at a terminal approved it, the file was written and the turn
completed; a second request (a network call) was approved but DNS stayed
denied (network approvals are not mapped). Gaps: no real Claude Code run, no
Project-wide "ask for everything" option, the coordinator mark is not carried
over `--node`, and a program driving a pseudo-terminal passes the CLI's
terminal check.

## Specs of completed slices

Acceptance specs moved verbatim from the roadmap once each slice was done.
Open follow-ups (S12r, S12c for Pi) stay in the roadmap.

**S12a live lane.** Replace the 5-second idle re-check of `observe.events`
with an in-memory notification at commit. Acceptance: change-to-client
latency p95 under 50 ms locally (today up to 5 s when idle), measured by a test
that commits events at random idle intervals; no lost or duplicated record
across 10,000 events and reconnects; idle CPU of the Node unchanged within
measurement noise.

**S12b attach.** Item vocabulary in protocol; Codex adapter keeping deltas,
proven by recorded fixtures; per-Session ingest with live and durable lanes;
`session.attach` (subscribe, replay or snapshot, `synchronized`, epoch); SDK
`attachSession`; one `client-core` reducer; `maia session attach`. Acceptance:
harness delta to rendered CLI line p95 under 100 ms locally at 1 and 100
streaming Sessions (synthetic harness); at most 3 durable writes per second per
streaming Session; attach catch-up of 1,000 records under 150 ms of median CPU
work; a slow subscriber gets `resync` without slowing others. The
`observation` metrics suite holds these budgets; `pnpm test` holds the same
scenarios to ten times them
([benchmarks](../benchmarks.md#suite-observation)). Done 2 October 2026
(source candidate, D-077): measured p95 36.0 ms at 1 and 39.3 ms at 100
Sessions, at most 2.78 durable writes per second per Session, catch-up p95 22.9
ms, and a stalled subscriber got `resync` while another viewer kept p95 36.1 ms
(`src/runtime/node-api/observation/attach.integration.test.ts` in the Node,
which drives a synthetic harness through the hub, the Node API server, the SDK
and the in-process `maia session attach` command, with 100 streaming Sessions
and six viewers). Follow-up S12t
first removes settled conversation content (D-168); S12r then purges a
Session's trace records when it is archived (S5) and 30 days after its
last activity (D-128). Until S12t, records keep command output and paths
unredacted (D-077 accepted risk).

**S12c adapters.** Claude Code and Pi adapters onto the S12b vocabulary, with
the same lanes, bounds and ordering check. Acceptance: fixtures prove each
mapping, no hidden reasoning in any record, and the S12b latency test passes
at 1 and 100 Sessions through the adapter. Claude Code done 2 October 2026
(source candidate, D-081): synthetic Agent SDK fixtures prove the text,
thinking-marker, tool, Bash, edit, usage, error, refusal and interrupt
mapping; thinking text, signatures and redacted thinking never reach a
viewer or `session_stream_records`, and an unreadable frame cannot wedge a
turn; delta to CLI line p95 34.6 ms at 1 and 37.2 ms at
100 Sessions. Pi waits for S23.

**S18a worker credential.** Acceptance: a worker Session reaches the Node only
with its own Session-bound credential; on Linux a worker cannot read the Node
runtime directory or the auth file (test with a hostile target); on macOS the
limitation is stated; a worker request outside its role fails with a typed
error.

**S18b guards.** Acceptance: depth, live children, messages per minute and
leases per Session each trip with a typed error naming the limit; defaults
configurable per Project; a fan-out test of 100 attempted children stops at
the limit with no partial Sessions.

### S24 gateway Connections

**S24.** Gateway Connections: Connection kind `gateway` with a validated base
URL and an API key in an owner-only file in its Node root (never in `.maia`,
the database, receipts, logs or argv); `maia login gateway --api-key-stdin`,
`maia connection models` (MCP `connection_models_list`),
`session create --connection <gateway> --executor <kind> [--model <id>]`.
Claude Code gets `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and
`ANTHROPIC_MODEL`; Codex a `maia-gateway` `model_provider` through `-c`
overrides on an empty per-Session `CODEX_HOME`, the key in
`MAIA_GATEWAY_API_KEY`. Quotas stay with the gateway; the Node keeps Session
caps, holds and receipts. API-key gateways first (Vercel AI Gateway); a
subscription-backed model proxy may breach provider terms, so the owner
decides per gateway ([decision](../decisions.md#d-071)). Tests use a real
loopback gateway. Follow-up: Pi and Maia agent on a gateway, after S23.
Status: Done for Claude Code and Codex (source candidate); Pi and Maia agent
follow-up.

### S25 Pi Durable evaluation

**S25.** Pi Durable evaluation, done 2 October 2026: wait.
`@earendil-works/pi-durable` is a separate agent kernel (its own extensions,
task scheduler and store, re-sending model requests after a crash, retries and
background compaction by default), not a durability layer for
`pi-coding-agent`; `pi-server`/`pi-protocol`/`pi-client` are source-only and
unauthenticated; the SQLite session backends were deleted upstream;
`@ai-sdk/harness-pi` runs an older Pi in process. Instead, AG3a rebuilds the
managed worker's Pi context from its own Pi session, read through Pi's
reader and checked against the S12t trace (D-168): at least 20 fixture Sessions rebuilt to the last completed turn, 50
forced kills per generation phase with every turn settled once and no
duplicate events or replayed tool effects, D-067 lists unchanged, no secrets
or hidden reasoning in rebuilt history, p95 ≤ 50 ms for 200 items. Revisit
when `pi-coding-agent` ships on `pi-durable` through npm, leaves Experimental
and keeps its schema for 2+ releases. Status: Evaluated: wait; AG3a after
S12b.

**S26 queue.** Acceptance: with one turn running, 7 queued turns (today's cap
of 8 pending counts the running turn) dispatch in send order, each exactly
once, across a Node restart mid-queue; recovery and all seven handoffs
complete within a 100 ms test-clock budget; a send past the cap fails with a typed
`turn_queue_full` error instead of today's generic retryable conflict;
cancelling a turn that already started dispatching fails with a typed error.

**S30 scheduled Sessions.** Acceptance, under a test clock: a 15-minute
schedule fires exactly 4 Sessions in an hour; an overlapping fire is skipped
with a recorded event; 3 fires missed during a Node outage give at most one
catch-up; a held Project or a disabled Connection fails the fire with a typed
reason; creation without confirmation fails; an expression under the minimum
interval is refused; disabling stops future fires within one tick.

## Done v1 rows

Rows moved verbatim from the roadmap's v1 table once done, apart from
relative links.

| Slice | Deliverable                                                                                                                                                                                                                                                                                                                                                                                         | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SP    | Vendor protocol, sandbox read-scope and subscription-billing spike                                                                                                                                                                                                                                                                                                                                  | Done (evidence in the decision record)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| S2a   | Connection records: `connection create/list/show/login/enable/disable`; explicit account required                                                                                                                                                                                                                                                                                                   | Done (source candidate)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| S3    | Codex executor Session (read-only profile) in a Maia worktree; per-Connection slots; typed usage limits                                                                                                                                                                                                                                                                                             | Done (source candidate; dogfooded limit, recovery, MCP containment). Reliability pass (3 Oct 2026, [D-090](../decisions.md#d-090)): a slow launch no longer locks out Codex, a crash frees it once the recorded tree is gone (macOS: group empty; [D-098](../decisions.md#d-098)); otherwise a person ends leftovers and runs `integration remove`, `plan`, `apply`; failed Sessions and turns say why, Maia gives up on a turn 30 s after a Codex retry notice without progress or at once on a refused credential, and a custom-provider Codex stays signed in |
| S3b   | `session observe`: live turn, native activity, idle/stall health and process usage per Session                                                                                                                                                                                                                                                                                                      | Done (source candidate)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| S4a   | `turn wait`, `session stop`/`resume`, compact digests, `maia-orchestration` Skill for Claude Code and Codex                                                                                                                                                                                                                                                                                         | Done: wait, stop, resume, and one `maia` plugin (Skill and `maia mcp`) that Claude Code and Codex 0.160+ install; [usability audit](./usability-audit.md) and its MCP budget test                                                                                                                                                                                                                                                                                                                                                                                |
| S4c   | `maia mcp`: coordinator tools generated from the protocol registry, no human-only operation except `turn.send`, stdio for the plugin and Codex; the same server over SSH reaches another host's Node                                                                                                                                                                                                | Done locally (20 tools; a headless Claude Code ran a two-worker fan-out through MCP alone); the Linux process host now exists as a source candidate, so SSH reach waits on vendor approval and a worker run on the VPS                                                                                                                                                                                                                                                                                                                                           |
| S3c   | Desktop Session list with live runtime state, pushed from `observe.events` through the native relay                                                                                                                                                                                                                                                                                                 | Done (source candidate; Node-side push verified; in-window visual check pending)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| S6    | Claude executor Session through the Agent SDK with a fixed read-only tool policy                                                                                                                                                                                                                                                                                                                    | Done (source candidate; dogfooded containment, recovery, stop and resume)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| S1    | External-coordinator principal with an allow list; only humans answer or confirm. [Spec](../../ROADMAP.md#swarm-coordination-slices)                                                                                                                                                                                                                                                                | Done (source candidate, D-086): `maia mcp` is the coordinator principal; the Node refuses it every non-coordinator operation with `role_denied`; follow-up (D-092): bind external-coordinator Project grants at MCP start and scope Session lists before pagination                                                                                                                                                                                                                                                                                              |
| S4b   | Question/answer loop and live tool approvals. [Spec](../../ROADMAP.md#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                    | Done (source candidate, D-086): Codex and Claude Code coding workers ask a person; one real Codex run approved through the CLI; no real Claude run                                                                                                                                                                                                                                                                                                                                                                                                               |
| S5    | Coding workers: write profile and Claude Bash sandbox; worktree per Session from a base ref, running the Project's setup command and copying the git-ignored files it lists; `session diff [--stat]`; `session archive` with a worktree cleanup proof (branch kept) and pruning of archived worktrees; integration only after a person confirms. [Spec](../../ROADMAP.md#swarm-coordination-slices) | Done (source candidate; Codex `maia-write` qualified on macOS against decoys, with `node`, `git status` and questions verified in a real Codex 0.160 run (D-101); the Claude Bash sandbox has no real-run evidence; Nodes refuse the Project setup command outside tests until a person approves an authority for it)                                                                                                                                                                                                                                            |
