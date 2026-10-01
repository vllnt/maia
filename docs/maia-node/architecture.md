# Maia Node Architecture and Implementation Plan

Status: normative target architecture over an implemented local Node
foundation. Every section is ready for vertical-slice implementation but
remains a target, not an implementation claim, until its operation, migration,
and recovery evidence is observed.

## Outcome

Maia Node is the durable local control plane and execution environment for Maia Agent Sessions. It is the sole persistence and enforcement owner for state, identity, authorization, worker processes, effect reconciliation, events, receipts, traces, evaluations, and recovery. It does not own the model loop, multi-Project scheduling decisions, or provider semantics.

```text
CLI / SDK / Swarm / A2A
           |
 authenticated operation transport
           |
        Maia Node
 protocol registry | SQLite | receipts | JSONL evidence
           |
 process supervisor + secret resolver
           |
 out-of-process Maia Agent worker
```

The [Maia Agent](../maia-agent/architecture.md) package supplies the Pi SDK kernel and local CLI process. [Maia Swarm](../maia-swarm/architecture.md) decides Project/Routine admission, Session-tree, queue, budget, placement, and voice-routing policy, then invokes Node operations to persist and enforce those decisions. [Providers and Login](../providers/architecture.md) owns adapter semantics and credential lifecycle policy; Node persists safe Connection records and resolves secret handles at the execution boundary. [Desktop and mobile clients](../clients/architecture.md) consume Node-owned SDK projections and never become another authority or streaming server.

The user and repository `.maia/` trees form the [shared Maia configuration](../../ARCHITECTURE.md#shared-maia-configuration). Node does not own or execute their prose directly; it persists exact admitted inventory/Project snapshots and exposes resolved bounded views to every component.

Cross-domain schemas, version negotiation, IDs, events, receipts, worker
framing, artifacts, and generation rules are normative in
[Maia normative contracts](../reference/contracts.md). Deployment, SQLite,
identity, backup/restore, observability, SLO, retention, and incident behavior
are normative in [Maia operations](../operations.md).

## V1 deployment decision

One Control Node is the sole durable writer. It hosts Node and Swarm Effect
services in one process and owns local SQLite. Local or remote Execution Nodes
are disposable fenced capacity and hold no competing Project/Session truth.
There is no SQLite replication, leader election, distributed transaction, or
separate Swarm database in v1. This decision is the only supported basis for
the multi-Node sections below.

### Execution-only composition target

Status: planned; no remote runtime or CLI startup flag is claimed here. The
[roadmap MN0–MN5 sequence](../../ROADMAP.md#multi-server-worker-execution-within-one-control-domain)
is the implementation order. Use the existing Maia Node executable with an
explicit execution-only composition, not a new package or Control Node copy.
It owns one local `WorkerProcessSupervisor` and the same narrow out-of-process
Maia Agent adapter. It does not open Control SQLite, run Swarm planning, accept
product-client mutations, or acquire business authority from cached assignments.

The supervisor connects outbound over the existing authenticated HTTP/WebSocket
transport to one pinned Control Node. Registry-owned machine operations deliver
assignment reads, acknowledgements, renewals, control instructions, and evidence;
notifications only trigger authoritative reads. Execution Nodes serve no inbound
worker-control API. After reconnect or restart they reconcile the exact
assignment/worker incarnation before launch. A finite locally enforced lease
bounds disconnected execution; stale-event rejection alone is not containment.
Local spool/checkpoint state is bounded recovery evidence, not a second ledger.
The [process layout](../operations.md#execution-only-process-target) owns its
lifecycle and security boundaries. Startup flags, wire schemas, TTL/skew bounds,
and storage limits are frozen with protocol/SDK/CLI tests in MN0 before MN1.

## Node ownership

| Node owns                                                            | Node does not own                         |
| -------------------------------------------------------------------- | ----------------------------------------- |
| durable Agent Session aggregate and revisions                        | Agent definition semantics or prompt text |
| activation/attempt/effect ledger                                     | provider model behavior                   |
| authenticated local IPC/HTTP transport                               | Swarm scheduling priority                 |
| process and worker supervision                                       | external executor state truth             |
| Connection public records, encrypted bindings, and secret resolution | provider-specific credential policy       |
| ordered events, command receipts, trace outbox, JSONL evidence       | client caches as authority                |
| evaluation runs and maintenance proposals                            | automatic semantic config rewrites        |
| A2A ingress normalization                                            | A2A peer authority over internal leases   |

`packages/protocol` is the sole public operation registry. Node repositories cannot expose an unregistered mutation. The exact CLI, model-tool, and JSON contracts are in [CLI and tool reference](../reference/cli.md).

## Identity, authentication, and tenancy

Every request resolves a server-created context before operation decoding reaches a domain service:

```ts
interface RequestContextV1 {
  readonly requestId: string;
  readonly actorId: string;
  readonly principalId: string;
  readonly transport: "local-ipc" | "loopback-http" | "remote-https";
  readonly clientSessionId: string;
  readonly deviceId: string | null;
  readonly operator: boolean;
  readonly projectGrants: ReadonlyArray<{
    readonly projectId: string;
    readonly capabilities: ReadonlyArray<string>;
  }>;
  readonly authenticatedAt: string;
  readonly expiresAt: string;
}
```

The caller cannot supply `actorId`, operator state, or Project grants as command input.

The interface above sketches the client principal, not an Execution Node login.
Before remote enrollment, MN0 must make the protocol-owned authenticated context
an explicit client/machine discriminated union. A machine branch binds Control
Node audience, Execution Node/device identity, certificate fingerprint,
registration epoch, exact Project/capability grants, and revocation revision;
these are resolved server-side, never supplied as trusted request claims.
Machine operations accept only that branch and the exact assigned scope; a
machine principal cannot obtain user/operator rights, issue human confirmation,
or invoke arbitrary product operations. A machine device record is not a User
Device membership, and certificate authentication is not the user's managed
Keychain credential lifecycle.

Enrollment requires the verified local owner and an authenticated, explicitly
confirmed administrator operation. The current local profile bearer alone is
not enrollment authority. Team invitations and cross-Control-Node clients may
follow later, but the owner bootstrap, managed admin authorization, machine
grants, revocation, and transport boundaries cannot be skipped.

Current local source candidate:

1. Node binds an ephemeral listener only to `127.0.0.1` and writes an
   owner-private, versioned connection descriptor and bearer credential in its
   profile runtime directory.
2. CLI and Node SDK discovery read those files through bounded no-follow
   operations, then authenticate a `node.status` identity probe.
3. Ordinary operations use the fixed `/api/v1/operations` HTTP endpoint.
   Observations use `/api/v1/observations` with the
   `maia.node.observations.v1` WebSocket subprotocol.
4. Node validates exact Host authority, rejects browser Origin and ambient
   credential headers, authenticates before reading a bounded body, and applies
   operation authorization through the same registry-backed executor.
5. Node restart replaces the credential and invalidates prior requests and
   signed observation cursors. Compatibility local IPC remains only during
   transport qualification.

The later managed-client target replaces the profile bearer with a short-lived
credential scoped to actor, device, client Session, endpoint audience, and
capabilities and stores it in the OS Keychain. Revocation, client exit, Node
restart policy, or expiry must invalidate that credential. This managed-client
credential lifecycle is not implemented by the source candidate above.

Loopback is a network boundary, not an authorization grant. Remote transport is
disabled by default. The qualified tailnet profile uses one-time local-admin
pairing, Node-generated keys, Control-Node-issued mTLS certificates, explicit
Project/capability grants, short expiry, rotation, and immediate revocation.
Tailscale identity is recorded as enrollment evidence but never replaces Maia
auth. Funnel is not enabled. Exact enrollment and revocation behavior is in
[Maia operations](../operations.md#identity-enrollment-and-secrets).

Authorization is default-deny. Filtering occurs before query, pagination, aggregation, sampling, or export. Non-operators cannot omit Project scope as an implicit “all.” Receipts, trace exports, evaluations, voice sessions, and external dispatches bind actor and Project.

## Coordinator owner isolation

The [Swarm ownership contract](../maia-swarm/architecture.md#coordinator-ownership-and-visibility)
is a discovery ceiling as well as an access rule: a Project sees no sibling
Projects; a Workspace sees only its own Project directory, not other Workspaces;
Maia sees its authorized Workspace directory and permitted summaries. Human
portfolio and internal system-service permissions are separate principals, never
ambient grants to a coordinator. Each brain has distinct durable context and
activation ownership while Node remains the sole trusted persistence authority.

Before query, search, pagination, counting, aggregation, context assembly or
provider export, resolve the exact authenticated principal, owner kind/identity,
Session, policy revision and operation grant. Enforce the ceiling below every
handler, including reflective catalogs, observations, errors and audit projections.
Caller input, parent IDs, role names and UI focus cannot replace that binding.
A Workspace's knowledge of a child does not grant the child's private history.
Cross-owner requests use admitted parent-mediated delegation, not a direct peer
bridge. Full lineage stays in protected Node records; recipient-visible receipts,
references and summaries must not disclose inaccessible sibling identifiers.

Partition histories, memory/indexes, prompts, tool projections, provider sessions,
evaluation records and any caches by their exact owner and effective policy.
Cache reuse additionally requires current source grants, input/rubric/model
identity and source revisions; no cross-owner deduplication may expose existence
or return another owner's result. Recheck revocation at dispatch, result read,
context load and export. Revoke an owner without changing a sibling's identity or
resources. A foreign known ID and an absent ID must not produce distinguishable
lookup details. Text supplied by a user may mention another scope, but it grants
no discovery or access; already disclosed context cannot be retroactively erased.

Runtime isolation also requires private state/working directories, no inherited
provider credentials or ambient home access, scoped IPC and resource supervision.
Code-capable activations require the separately qualified OS containment profile
for filesystem, process and network access. Different prompts, processes, Pi
Sessions or Git worktrees alone are not a sandbox. Until denial/escape and
revocation tests pass, report logical scoping or a blocked profile, not full
isolation. No new container/service dependency is approved by this contract.

The Project-oriented request/Session sketches in this document are not schemas
for global or Workspace owners. R3 must add the closed owner variants, uniqueness
and migration/refusal behavior through Protocol → SDK → Node → CLI → Agent.
Preserve existing Project identities and receipts; do not repurpose an existing
Project as an all-powerful coordinator or silently migrate live state.

## Durable native Agent Session

An Agent Session is one stable Maia aggregate. Pi worker process IDs, Pi in-memory Session IDs, and provider request IDs are implementation references only.

R3's [ordinary Workspace Session contract](../reference/contracts.md#ordinary-workspace-session-ownership)
extends this same aggregate: an empty organizational Workspace can own multiple
ordinary Sessions without a Project, repository or Execution Environment. Owner
kind/identity and ordinary/coordinator designation are separate. Apply canonical
home uniqueness only to designated home Sessions, not every Session sharing an
owner/Agent definition. Creation persists conversation metadata only; reopening
history does not activate a worker or restore an archived Session. Conversation
continuation needs the admitted lifecycle and owner-aware configuration/context,
provider/export/budget and supervised-runtime gates. Do not satisfy Project-only
resolver assumptions with a fake Project, ambient directory or hidden environment.
No shell/file/process tools follow from a conversation without execution grants.

Partition Session-private history, provider state and context/cache entries by
exact owner, Session and effective policy; only separately authorized shared
knowledge is reusable. Enforce current grants on list/show/history/continuation
and after reconnect or revocation. Restart, navigation, Project creation and
parent-mediated delegation preserve the Workspace Session's identity and owner.
Preserve existing Project Session wire bindings/history under the versioned
migration; unsupported Workspace owners stay unavailable until R3 qualifies.

Required target fields include:

- Agent Session, exact owner kind/identity, Agent definition snapshot and optional
  same-owner parent/root IDs; Project-owned Sessions require their Project ID;
  global/Workspace variants remain blocked until the R3 protocol/storage extension;
- home/local/external mode and normalized lifecycle;
- admitted config/context/Agent digest references;
- revision and last event sequence;
- current activation/assignment/lease references;
- Connection/model/executor selection evidence;
- budget and deadline projections;
- timestamps and archive/tombstone metadata.

Native durable Session lifecycle:

```text
created -> queued -> starting -> running
running -> idle|waiting|blocked|stopping
idle|waiting|blocked -> queued
starting|running|stopping -> outcome-unknown -> reconciling
reconciling -> running|idle|completed|failed|cancelled|blocked
stopping -> idle|completed|cancelled|failed
created|queued|starting -> cancelled|failed
running|idle|waiting|blocked -> completed|failed|cancelled
completed|failed|cancelled -> archived
```

Rules:

- ordinary Sessions terminate; a Swarm home Session returns to `idle` after an activation;
- `waiting` releases the worker lease while waiting for exact input;
- `blocked` names a missing authority or external-state condition;
- `outcome-unknown` always enters reconciliation before any retry;
- `archived` is terminal and immutable in v1; v1 has no Session restore operation;
- timeouts and process death are observations, not proof of semantic failure/cancellation;
- every edge validates an expected aggregate revision and emits one ordered event.

## Activations, attempts, and effects

Each prompt or wake creates one semantic `activationId`. Infrastructure retries increment `attemptNumber`; they do not create a new Session or silently replay model work.

```text
admitted -> assigned -> starting -> running -> succeeded|failed|cancelled
assigned|starting|running -> outcome-unknown -> reconciling
reconciling -> running|succeeded|failed|cancelled|blocked
```

An activation freezes Session/config/context/Agent/instruction digests, attempt number, assignment revision, lease epoch, provider/model, budget reservation, deadline, and idempotency key. Every worker event echoes activation, attempt, and epoch.

Consequential tool effects follow:

1. transactionally persist authorization, normalized input digest, `effectId`, expected revisions, idempotency key, reservation, and outbox event;
2. dispatch only after a fenced worker assignment is valid;
3. persist the receipt before returning the result to the model;
4. on restart, replay a stored result when the receipt proves completion;
5. execute an un-applied intent only when the operation contract proves it safe;
6. block an unknown effect until adapter- or operator-specific reconciliation.

`effectId` is stable for `(activationId, modelToolCallId)`. Repeating a different input with the same identity is a conflict. Node never replays an effect merely because the worker process disappeared.

### Effect-class recovery contract

The protocol registry assigns every consequential operation one recovery class. “Exactly once” is claimed only when durable evidence proves it; an unknowable external outcome is a first-class terminal-blocking result, never a retry hint.

| Effect class                         | Pre-dispatch witness                                        | Completion witness                                                    | Safe replay predicate                                                                      | Unknown outcome                                                | Reconciler and terminal receipt                                                               |
| ------------------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| file create/replace/edit             | intent, canonical path, prior digest/absence, result digest | observed file digest equals result digest                             | current digest still equals declared prior digest or result digest                         | path state matches neither digest                              | workspace reconciler, 30 s; `completed`, `not-applied`, or `outcome-unknown`                  |
| shell execution                      | intent, profile digest, argv digest, worker epoch           | durable child exit plus captured output digest                        | only when an operation-specific external idempotency witness is declared; never by default | dispatch may have occurred without durable child/exit evidence | process supervisor, 30 s; `completed` or `outcome-unknown`                                    |
| background process start             | intent, process ID, profile, argv digest, epoch             | supervised OS identity and start marker                               | same process ID is absent and supervisor proves dispatch never occurred                    | PID/child identity cannot be tied to the intent                | process supervisor, 30 s; `running`, `not-applied`, or `outcome-unknown`                      |
| process input/stop/clear             | intent, process revision, input/output digest               | new process revision and acknowledged action                          | current revision equals prior revision and supervisor proves no acknowledgement            | process disappeared or acknowledgement is lost                 | process supervisor, 15 s; `completed`, `not-applied`, or `outcome-unknown`                    |
| MCP mutation                         | intent, server/tool/schema digest, upstream idempotency key | trusted upstream operation ID/result digest or verified postcondition | adapter declares idempotency-key support or a deterministic postcondition                  | upstream has neither lookup nor postcondition evidence         | MCP adapter, adapter timeout capped at 120 s; `completed` or `outcome-unknown`                |
| external Agent dispatch/message/stop | intent, Connection, remote identity/idempotency key         | fresh provider object/message/action identity                         | adapter proves idempotent create/send/stop for the exact key                               | provider accepted request but identity cannot be recovered     | executor adapter, 5 min bounded reconciliation; `accepted`, `completed`, or `outcome-unknown` |
| provider model/realtime request      | request and turn IDs, Connection lease, input digest        | provider response/turn ID and terminal event                          | provider documents exact request replay for that identifier                                | stream disconnects after dispatch without terminal evidence    | provider adapter, 60 s; `completed`, `cancelled`, or `outcome-unknown`                        |

Each row becomes a closed `RecoveryPolicyV1` record referenced by the operation registry. An adapter cannot mark an effect replay-safe dynamically. Timeout leaves the ledger reserved and blocks a new effect with the same semantic identity until reconciliation or an authorized operator resolution operation records evidence.

## Session support aggregates

Tasks, goals, interactions, and processes are durable Node-owned aggregates even though the model accesses them through Agent tools.

- A Session has one `session_task_ledger` revision and zero or more tasks. Task IDs are unique within the Session; subjects need not be unique. Lifecycle is `pending -> in-progress -> blocked -> in-progress -> completed`, with cancellation from any nonterminal state and archival only from `completed` or `cancelled`. V1 deliberately has no dependencies or task graph.
- A Session has at most one current goal and immutable prior goal revisions. Goal lifecycle is `active <-> paused`, then `done` or `abandoned`. `rewrite` is create-only when no goal exists or CAS replacement of the current goal; terminal goals require an explicit rewrite to establish a new goal.
- A question interaction is actor-, Project-, Session-, and activation-bound. Lifecycle is `pending -> answered | cancelled | expired`. `interaction.respond` requires the expected revision, one idempotency key, and an answer matching the frozen question schema. Acceptance records responder identity, answer digest, answered time, and wake disposition (`resume-waiting-session` or `record-only`) atomically with an inbox/event row. Replays return the prior receipt; another answer is a conflict.
- A Session process is bound to the activation, execution profile, supervisor identity, and lease epoch. Lifecycle is `starting -> running -> exited | stopped | failed | outcome-unknown`; output chunks have monotonic per-process sequence and byte offsets. A process cannot outlive Session shutdown unless a separate operator-owned service operation adopts it.

Interaction answer schemas are closed: free text `{kind:"text", value}` with `value` at most 16 KiB; selection `{kind:"selection", optionIds}` with one to eight IDs allowed by the frozen question; structured `{kind:"json", value}` only when the interaction stores an exact protocol schema digest. Expiry or cancellation wakes the waiting Session with a typed non-answer event and never fabricates model input.

### Preview and confirmation persistence

`operation_previews` stores preview ID, operation ID, normalized input digest, actor, device/client Session, exact target IDs and revisions, risk, policy revision, creation/expiry, and invalidation reason. A preview contains no reusable secret.

`confirmation_consumptions` stores a one-way token digest, preview ID, actor, device/client Session, optional voice Session/turn, consumed time, command ID, and resulting receipt ID. The unique token digest and unique preview ID enforce one-time use. `confirmation.consume` transactionally verifies identity, expiry, unchanged operation/input/targets/revisions/policy, consumes the proof, and admits the exact command. Any drift, reconnect identity change, competing mutation, logout, Project hold, or policy revision invalidates the preview. A replay with the same command ID returns its receipt; no proof is ever returned to a model.

## Worker and process supervision

Pi SDK runs out of process behind a versioned NDJSON worker protocol. The worker receives only:

- exact Maia Session and activation IDs;
- working directory/workspace grant;
- resolved Agent/context snapshot references or bounded content;
- allowed tool manifest and execution profile;
- selected model and one bounded credential handle/material;
- redacted durable history required for the activation;
- request size, output size, timeout, and interruption limits.

The worker uses in-memory Pi state. Pi session JSONL is not authoritative. Startup, prompt, interrupt, heartbeat, and shutdown requests are idempotent and bounded. Node treats malformed frames, oversize payloads, wrong model/Session identity, stale epoch, and request-ID reuse with different input as typed failures.

### Execution profiles

The model-facing `shell` and `process` tools are absent unless the activation resolves an enforceable profile:

```ts
interface ExecutionProfileV1 {
  readonly profileId: string;
  readonly workspaceRoots: ReadonlyArray<{
    readonly path: string;
    readonly access: "read" | "read-write";
  }>;
  readonly environmentAllowlist: ReadonlyArray<string>;
  readonly secretBindings: ReadonlyArray<string>;
  readonly networkPolicy: "none" | "allowlisted";
  readonly allowedHosts: ReadonlyArray<string>;
  readonly executablePolicyDigest: string;
  readonly maxProcesses: number;
  readonly maxRssBytes: number;
  readonly maxOutputBytes: number;
  readonly maxRuntimeMs: number;
  readonly sandbox: { readonly kind: string; readonly identity: string } | null;
}
```

Project files cannot broaden this profile. If requested guarantees cannot be enforced, activation fails. Unsandboxed host execution is an explicit privileged operator-only mode and is never selected by a Project default. A worktree is not a sandbox, and Pi does not provide one.

V1 admits exactly two execution-profile classes:

| Class                      | Process tools | Eligible callers                                | Remote/Routine/peer/voice     |
| -------------------------- | ------------- | ----------------------------------------------- | ----------------------------- |
| `managed-read-only`        | absent        | managed local or Execution Node Session         | allowed if separately granted |
| `local-operator-workspace` | unsandboxed   | foreground local OS user on an attached CLI/TUI | forbidden                     |

`local-operator-workspace` requires an explicit per-activation preview and
confirmation, prints an unsandboxed warning, limits roots/environment/network,
and terminates when the foreground client exits or detaches. It cannot be
selected by an Agent, Project, Routine, child Session, remote device, A2A peer,
voice client, or external executor. It is a development escape hatch, not a
sandbox claim.

The initial remote pool slice is limited to separately granted `managed-read-only`
behavior; even that profile still needs multi-host transport and containment
qualification. Registration may have no prepared environments; placement must
bind an exact admitted Execution Environment, preserving its existing execution
`workspace_*` identity through the [versioned naming migration](../reference/contracts.md#workspace-and-execution-environment-naming).
An organizational Workspace is a separate scope; neither renaming nor host
enrollment grants environment access. Environment preparation is a separate trusted
operation and must not grant worker write authority. Remote repository editing,
builds, tests, and shell execution require the additional containment gate below,
not the local operator escape hatch. Report read-only qualification separately
from remote coding capability.

Managed `shell`/`process` remains unavailable until a concrete OS containment
adapter qualifies filesystem, process, network, resource, secret, and escape
tests on the target platform. Adding such an adapter requires a decision entry,
new capability ID, clean-host evidence, and no weakening fallback. This keeps
the model tool schema ready while failing closed on the currently missing macOS
hard-containment mechanism.

Session-owned `process` children stop on Session shutdown. Reboot-durable services require separate Node job/service operations with supervisor identity, recovery policy, idempotency, receipts, and operator authorization; they are not disguised as Agent processes.

## Assignment and fencing

```ts
interface SessionAssignmentV1 {
  readonly agentSessionId: string;
  readonly activationId: string;
  readonly nodeId: string;
  readonly workerId: string;
  readonly assignmentRevision: number;
  readonly leaseEpoch: number;
  readonly expiresAt: string;
}
```

Acquire, renew, drain, release, expiry, and handoff are CAS operations. Every event/effect writer carries the current epoch. Stale epochs fail. `uncertain` assignment state preserves exclusivity until positive cleanup or expiry reconciliation. Swarm plans placement; the Control Node persists and fences assignments while the selected host's Node supervisor enforces local process scope and lease expiry. Missing connectivity does not prove cleanup or undo external effects.

MN0 extends the assignment schema above with exact Control Node/registration
incarnation, environment/provenance and capability revisions, worker incarnation,
and delivery/reconciliation identifiers. Local existing assignment rows bind to
local Control Node capacity without being reinterpreted as enrolled remote
Nodes. Additive migrations preserve Session IDs, attempts, events, and receipts.
Remote start, steer, and cancel use the same durable ownership and idempotency
rules; uncertain acknowledgement is reconciled before any duplicate delivery
could create another worker.

## Ordered events, receipts, and projections

Event order is monotonic per `streamOwnerId`, normally an Agent Session or Routine tick. There is no global causal sequence. Each accepted mutation writes aggregate state, command receipt, canonical event, budget/reservation change, and trace-outbox row in one SQLite transaction. The observation plane may add logical partition offsets for replay and fan-out; those offsets never replace owner sequence or imply cross-owner causality.

Receipts prove the accepted/rejected operation outcome. They do not prove downstream completion unless the operation contract permits synchronous completion and says so. Retries reuse the same idempotency key and reconcile the prior receipt first.

Client, SDK, Swarm, UI, and transcript views are replaceable projections. A stale projection carries `observedAt` and cannot overwrite a newer server revision or invent health/lifecycle state.

### Observation ingestion and streaming server

Node exposes every authorized Session and system domain through the shared
`ObservationRecordV1` contract. Workers never serve clients and never multiply
work by viewer count. One worker or adapter emitter submits bounded batches to
`ObservationIngress`; Node normalizes identity, schema, classification,
redaction, partition, and correlation once before any fan-out.

The authoritative lane originates from the existing transaction/outbox path.
It is replayable and unsampled. The diagnostic lane accepts non-blocking
batches into a per-process queue and Node spool, coalesces text/log deltas, and
records explicit gaps on saturation. Final messages, tool/effect outcomes,
provider attempt state, usage, and lifecycle remain authoritative regardless of
diagnostic pressure.

`StreamBroker` subscribes to committed observation partitions, not to workers.
It shares encoded immutable batches across matching subscribers, gives each
subscriber an independent bounded queue, and disconnects slow consumers with a
resumable cursor. Attachments, generic SDK observers, mobile applications, and
Swarm processors therefore cannot block ingestion or one another.

`ProjectionRunner` uses durable processor/partition checkpoints. A processor
batch and its materialized projection commit with one checkpoint advance.
Restart replays after that sequence; duplicate delivery is harmless. Processor
failures change only their health/lag state unless their projection is a named
admission dependency. Swarm scheduling projections are required dependencies;
optional search/eval/export projections may lag without stopping an Agent.

The concrete Effect ports are:

```ts
interface ObservationIngress {
  readonly publishCommitted: (
    records: ReadonlyArray<CommittedEventRefV1>,
  ) => Effect<void>;
  readonly offerDiagnostic: (
    records: ReadonlyArray<DiagnosticObservationInputV1>,
  ) => Effect<ObservationOfferResultV1>;
}

interface ObservationStore {
  readonly snapshot: (
    query: AuthorizedObservationQueryV1,
  ) => Effect<ObservationSnapshotV1>;
  readonly readBatch: (
    query: AuthorizedObservationQueryV1,
    cursor: ObservationCursorV1,
  ) => Effect<ObservationBatchV1>;
}

interface ObservationProcessor {
  readonly descriptor: ObservationProcessorDescriptorV1;
  readonly process: (
    batch: ObservationBatchV1,
    checkpoint: ObservationProcessorCheckpointV1,
  ) => Effect<ObservationProjectionCommitV1>;
}
```

`publishCommitted` can reference only an already committed event/outbox row; it
cannot create a canonical event or bypass the owning aggregate transaction.

These are service interfaces, not public plugin execution. A processor is
registered by reviewed code and an admitted descriptor; Project files cannot
load arbitrary processor modules. The initial implementations remain in the
Control Node process and use the existing SQLite/JSONL/artifact boundaries.
They can move out of process only behind the same contracts and replay tests.

### Live Session item stream

Status (1 October 2026): **planned, not implemented.** Today the three
harnesses keep only a turn's final text (at most 32 KiB) and drop deltas;
`observe.events` pushes change signals without content and re-checks every
5 seconds when idle; no attach operation exists. This section is the target
for roadmap slice S12; `ObservationIngress`, `StreamBroker` and attachments
above are its implementation owners.

**One vocabulary for every harness.** `packages/protocol` defines Session →
Turn → Item. Item kinds: `message`, `reasoning`, `tool_call`, `command`,
`file_change`, `approval_request`, `error`, `usage`. Durable events are
`turn.started`, `item.started`, `item.completed` and `turn.completed`;
`item.delta` (appended text or tool output) is ephemeral. Every record carries
the Session, item, owner sequence and the Node `epoch`. Harness-specific data
goes in a namespaced `extension` field that older clients decode as unknown.

**Adapters live in the Node, harnesses stay unmodified.** One adapter per
harness reads that harness's public interface (Codex app-server notifications,
Claude Agent SDK partial messages and tool events, Pi RPC `message_update` and
tool events) and emits the vocabulary above. Adding a harness means adding an
adapter with recorded fixtures: real vendor streams replayed into the adapter
must produce the expected records, and one shared test checks ordering
(`started` → `delta` → `completed`) for every adapter. Maia's own managed Pi
worker may emit the vocabulary directly.

**One writer, two lanes.** A per-Session ingest assigns the owner sequence.
The live lane publishes to an in-memory PubSub, coalescing deltas every
33–50 ms and keeping each open item's current text, so a late viewer sees a
partial answer at once. The durable lane commits finished items and
checkpoints about every 400 ms in batched transactions, never one row per
token. Live delivery does not wait for the durable commit.

**Attach order.** Subscribe to the live lane first, then replay from the
client's cursor, or send a snapshot when the gap exceeds 1,000 records or
8 MiB, then send `synchronized`, then live records; the client drops
duplicates by sequence. A changed `epoch` means the Node restarted and the
client resynchronizes. Open approval requests are delivered again on every
attach. A slow subscriber gets `resync` instead of slowing the producer or
other viewers. One controller holds input and approvals; any number of
viewers observe. `sessions.watch` carries only state and activity for
dashboards; full item streams go to attached Sessions only.

**Clients.** The SDK exposes `attachSession()` as an async iterable over the
same frames on every transport (local WebSocket, the Desktop relay, an SSH
stdio bridge to a remote Node). One pure reducer in `packages/client-core`
turns records into view state for the CLI (`maia session attach`), Desktop and
mobile alike.

**Latency budget (to be measured, not yet observed).** Local, harness output
to rendered client: p50 30–40 ms, p95 under 100 ms (coalescing window,
loopback, one frame of rendering). Remote over SSH: add one-way network
latency. A CI benchmark with a synthetic harness (1 and 100 Sessions)
timestamps ingest and render and fails above the local p95 budget.

### Ephemeral client attachments

A client attachment connects one authenticated renderer to one durable Agent Session. It is not part of the Session aggregate and does not own model execution, worker leases, inbox state, or lifecycle.

```ts
interface ClientAttachmentV1 {
  readonly schemaVersion: "maia.client-attachment.v1";
  readonly attachmentId: string;
  readonly agentSessionId: string;
  readonly clientSessionId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly rendererKind: "pi-tui" | "desktop" | "mobile" | "sdk";
  readonly rendererVersion: string;
  readonly modes: ReadonlyArray<"view" | "send">;
  readonly snapshotWatermark: string;
  readonly acknowledgedEventCursor: string | null;
  readonly heartbeatIntervalMs: 5000;
  readonly maxMissedHeartbeats: 3;
  readonly maxBufferedEvents: 256;
  readonly maxBufferedBytes: 2097152;
  readonly connectedAt: string;
  readonly expiresAt: string;
}
```

Node authorizes the exact Session before snapshot or subscription creation. Attachments are bounded, heartbeat-expiring connection records; multiple viewers are allowed, and every send still executes `session.send` with its own actor, expected revision, idempotency key, and receipt. Clean detach, timeout, transport loss, or Node restart closes the attachment only. Reconnect uses a new `attachmentId` and an authorized cursor; cursor gaps trigger normal bounded resynchronization.

Attachments live in an in-memory registry with a non-authoritative live presence
projection. They are deliberately absent from durable Session tables and the
backup/restore contract. Redacted open/heartbeat-gap/close/revoke observations
are required operational evidence, but no attachment event implies that the
Agent Session stopped. Limits are 8 attachments per Session, 32 per actor, and
256 per Node; authorization may narrow them.

The registered operations are `session.attachment.open`,
`session.attachment.heartbeat`, `session.attachment.close`, and operator-only
`session.attachment.revoke`. Open accepts one exact `agentSessionId`, optional
event cursor, requested modes, renderer identity, and terminal capabilities;
authorization may narrow modes. Heartbeat acknowledges the highest fully
rendered cursor. Close accepts only an attachment owned by the authenticated
client and is idempotent. Revoke requires the attachment ID, reason, preview,
confirmation, and receipt. Open/heartbeat/close have closed schemas and typed
authorization/cursor errors but no Session CAS because they cannot mutate the
Session aggregate. Model activations are never granted any attachment
operation.

## Canonical Node state

Runtime data uses the platform Maia state directory:

```text
<maia-state>/
  node.sqlite
  control.lock
  endpoint.json
  evidence/<project-id>/<owner-type>/<owner-id>/
    <first-sequence>-<last-sequence>.jsonl
    <first-sequence>-<last-sequence>.manifest.json
  artifacts/<project-id>/<digest-prefix>/<digest>
  backups/<backup-id>/
  spool/
```

SQLite is authoritative for aggregates, revisions, identity, idempotency,
receipts, and indexes. Segmented JSONL is immutable detailed evidence and an
evaluation input. Credentials and client/Node private keys live in macOS
Keychain, not this tree. Canonical logs never live beside versioned Agent or
Routine definitions: that would dirty repositories, mix policy with sensitive
runtime state, and lose truth when a worktree moves.

There is one redacted event ledger per Session. A transcript is a rebuildable projection whose rows cite exact source event IDs; it accepts no independent writes.

## JSONL commit and recovery protocol

1. The aggregate transaction inserts the canonical event and one outbox row keyed by `(streamOwnerId, eventSequence)`.
2. The projector claims bounded rows, appends canonical encoded lines, flushes/fsyncs according to the storage profile, and records segment path, offset, record digest, projector epoch, and prior digest.
3. A second transaction marks the row projected only when the exact bytes are durable.
4. Restart truncates an incomplete final line, validates the segment chain, and replays unprojected rows idempotently.
5. Same owner/sequence/digest is a replay; same owner/sequence with another digest is corruption and blocks the stream.

Segments use owner-only permissions, atomic create/rename, bounded line/segment sizes, a previous-segment digest chain, and a terminal checksum record. Disk-full or corruption fails consequential mutations closed after a bounded outbox threshold; evidence is never silently dropped.

Trace records are `eventType`-discriminated safe DTOs. Classification and redaction occur before the aggregate transaction. Secrets, credentials, auth headers, environment dumps, hidden reasoning, raw audio, and unrestricted tool output are never persisted. Large policy-allowed content becomes an encrypted artifact reference.

Retention expires content/artifacts according to policy while preserving minimum receipt/event integrity metadata. Deletion writes a tombstone receipt. Encryption keys are Node/operator-owned, identified by key ID, and rotated by rewrite to a new segment rather than in-place mutation.

## Trace authorization and exports

`trace.view`, `trace.export`, and `eval.run` are distinct grants. Authorization and Project filtering happen before search, sampling, pagination, or aggregation.

An export records actor, Project, evidence-manifest/query digest, redaction policy and digest, content classification, retention expiry, destination digest, and `sourceAuthority: false`. Default exports use owner-only Node state. An explicit Project destination uses canonical path resolution, symlink containment, create-new semantics, and confirmation for overwrite.

The optional ignored `.maia/state/exports/<export-id>/` path is a redacted copy only. It is never read back as authority.

## Shared semantic evaluation

**R10a delivery target; availability requires current contract and runtime evidence.**
One Node-owned Effect service provides bounded semantic judgments on permitted
subjects. Internal Node programs use its typed service port; authorized product
clients/external coordinators use public SDK operations; managed coordinators/bots
use explicitly admitted projections. Execution-worker projections exclude direct
evaluation access. All exposed paths converge on the same protocol validation,
principal/owner binding, policy, limits and receipt semantics. No separate classifier backend,
model loop, domain-specific router registry or dynamic plugin system is required.

| Primitive      | Question meaning                                                 | Preserved answer semantics                                                      |
| -------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Choice         | Select one of the supplied options; include no-match when needed | Selected option; distribution when supplied by the provider                     |
| Score          | Position on at least two ordered rubric levels                   | Fractional score in `[0, levels.length - 1]`; level distribution when supplied  |
| Boolean / Noul | Probability that the stated condition is true                    | Probability in `[0, 1]`, not a separate confidence or degree-of-intensity score |

Jev is the intended native evaluator through AI SDK `experimental_evaluate` and
an explicitly admitted Gateway/model instance. Pin and verify the experimental
SDK/provider closure before integration; source availability, pricing, latency
and quality are not established by this document. The previously inspected
installed closure lacked the required evaluation exports. Dependency changes,
credentials and paid calls require separate approval. Do not silently substitute
a language model with different probability semantics or use global SDK defaults.

The operation contract must freeze before implementation:

- Strict bounded JSON state and a nonempty named question map, inline or referencing
  an exact admitted rubric revision/digest. State is untrusted supplied material or
  an authorized source projection, never proof of the caller's asserted facts.
- Node-bound actor, owner and source-access/export policy; input, question/rubric,
  candidate and source revision/digests; optional exact snapshot reference. A caller
  cannot name a broader actor or fetch arbitrary state by asking the evaluator.
- Registry-owned size/question/option limits, deadline, concurrency and per-call/
  owner spend reservations. Provider export and spending are effects, not an
  ordinary free read. Configuration admission grants bounded repeated use;
  widening that grant follows trusted preview/confirmation. No model self-approval.
- Complete typed answers with preserved raw values, available distributions,
  provider-specific confidence/rounding, model identity, usage (unknown stays
  unknown), timing, source coverage and advisory status. Provider confidence is
  not a portable probability of correctness and never proves verified completion.
- Exact errors for invalid input/output, unsupported capability, unavailable
  provider, denied export, exhausted budget, timeout and cancellation. Never fill
  missing answers, invent distributions or return partial results as success.
- Stable invocation identity bound to normalized input and owner, effect/receipt
  reconciliation and restart policy. Same-key changed input conflicts; a lost
  provider response may leave cost/outcome unknown. Do not promise exactly-once
  external billing or blindly repeat a paid request under a fresh identity.
- Retention/redaction and minimal provenance receipts. No raw input, private
  transcript, credentials or provider response bodies in default diagnostic logs.
  Durable sensitive payloads require explicit retention policy; no runtime data
  is written into versioned `.maia` intent.

Provide explicit live, disabled and deterministic test Layers. Wrap the SDK's
native Promise only at the adapter boundary and propagate Effect interruption to
its abort signal. Scope all resources; use finite admission limits and disable
SDK automatic retries unless the frozen policy explicitly accounts for them.
Preserve cancellation versus unknown external outcomes. Disabled services read no
evaluator credentials and make no provider calls. Failures leave unrelated manual
controls, observations, receipts and deterministic resource handling available;
automated readiness follows the [LLM/Jev gate](../maia-swarm/architecture.md#roles-and-readiness),
not a hidden deterministic or alternate-model AI fallback.

### Agent use and bounded composition

Explicitly granted coordinators/bots may ask their own permitted questions through
the same service; central routing/context/model setup reuses it on behalf of
LLM-only execution workers. Invocation authority comes from the frozen projection,
not a role, Skill, model confidence or possession of a provider key. An ordinary operational
question does not load `EVAL.md` or grant maintenance/evaluator write authority.

Batch independent questions over one shared state, including explicitly stated
speculative premises. Questions in that call do not observe one another's answers;
ignore unused branches. Use a later request only for answers/evidence needed to
construct new state or candidates. An array is one shared state, not an implicit
batch of unrelated subjects. Multi-label classification uses multiple Booleans;
ranking uses comparable Scores; composition and thresholds remain ordinary code.

Bound total calls, depth, candidates, time and cost for an entire request, not
only each call. Start with a parallel assessment and at most one evidence-dependent
follow-up in the first routing pilot; later expansion needs measured benefit and
an admitted budget. Adaptive selection may recommend clarification, retrieval,
reasoning effort or eligible worker/tool candidates. Reuse the existing Agent
loop and task owners, not a generic workflow DSL or self-expanding classifier tree.
A reasoning model proposes novel plans; Jev selects/scores supplied alternatives.
Correlated judgments are not independent evidence, scores cannot grant permission,
and self-assessment cannot replace required independent verification.

Keep authorized eligibility separate from relevance. Node filters candidates
before Jev; a coordinator can request another bounded authorized catalog search
when its shortlist is insufficient. Exact manual controls need no classifier;
exact destinations do not remove AI mode's remaining context/setup/readiness gates. Measure
end-to-end quality, abstention, missed constraints, latency and cost against a
labeled deterministic baseline before enabling each adaptive consumer. No claim
of unlimited parallelism, universal thresholds or guaranteed cheap/fast operation.

This online primitive is distinct from the frozen Agent/Routine evaluation runs
below. The latter may reuse the adapter but retain their own dataset, rubric,
comparability, isolation and human-review contracts. No new operation ID, CLI
command or agent tool name is advertised until protocol/SDK/Node/CLI parity exists.

## Evaluations and maintenance proposals

Operational Sessions never load `EVAL.md`. An evaluation run freezes:

- subject ID/revision/snapshot digest and `EVAL.md` digest;
- canonical trace query and `asOfSequence`/time cutoff;
- deterministic sampling algorithm, seed, ordered evidence digests;
- trace schema and redaction policy digests;
- evaluator adapter/model/version and prompt/template digest;
- tool policy, scoring schema, budget, timestamps, and result digest.

Trace, rubric, and evidence content is untrusted. Evaluation activations have no filesystem, process, peer, arbitrary network, or mutation tools beyond the exact evaluator model call and proposal creation. Model scores are auditable inputs, not assumed deterministic truth. Comparisons require a matching comparability tuple or return a clearly non-comparable exploratory result.

Maintenance proposals never rewrite config automatically. The protocol-owned `auto-safe` registry may operate only on derived Node state such as rebuilding an index or clearing an expired cache. It excludes prompts, Skills, Agents, Routines, `EVAL.md`, Connections, secrets, authority, ACL, retention, and evaluator configuration. Every safe apply still uses exact diff/digests, independent deterministic validation, CAS, idempotency, and receipt.

### Evaluation result contract

An evaluation dataset is an ordered manifest of immutable trace/event/artifact
digests plus inclusion/exclusion reasons and optional human labels. The
evaluation result is closed and comparable:

```ts
interface EvaluationResultV1 {
  readonly schemaVersion: "maia.evaluation-result.v1";
  readonly evaluationId: string;
  readonly subject: {
    readonly kind: "agent" | "routine";
    readonly ref: string;
    readonly revision: number;
    readonly snapshotDigest: string;
  };
  readonly datasetDigest: `sha256:${string}`;
  readonly rubricDigest: `sha256:${string}`;
  readonly evaluatorDigest: `sha256:${string}`;
  readonly redactionPolicyDigest: `sha256:${string}`;
  readonly normalizationVersion: string;
  readonly cases: ReadonlyArray<{
    readonly caseId: string;
    readonly evidenceDigests: ReadonlyArray<string>;
    readonly rawScores: Readonly<Record<string, number>>;
    readonly normalizedScores: Readonly<Record<string, number>>;
    readonly disposition: "scored" | "abstained" | "invalid";
    readonly reason?: string;
  }>;
  readonly aggregate: Readonly<Record<string, number>>;
  readonly weightedScore: number;
  readonly passed: boolean;
  readonly confidence: {
    readonly method: string;
    readonly lower: number;
    readonly upper: number;
  } | null;
  readonly createdAt: string;
}
```

`EVAL.md` frontmatter declares schema version, dataset selector, deterministic
sampling seed, scoring dimensions, weight for every dimension, pass threshold,
minimum valid cases, abstention policy, and human-review requirement. Weights
must total exactly 1. Missing/redacted evidence follows the declared invalid or
abstention rule; it is never silently scored as success. `eval.compare` requires
matching dataset, rubric, evaluator, redaction, and normalization digests unless
the caller explicitly requests a non-comparable exploratory report.

## Authoritative graph snapshots and semantic views

**R1/R10b target.** Build the state graph from existing Node records and committed
relationships: Workspace membership, Project/Session ownership, work dependencies,
assignments, artifacts and receipts. This is an observation read projection, not
a graph database, a new scheduling product or an LLM-generated source of truth.
Only supported recorded entities/edges are included; missing data stays unknown.

Bind each bounded snapshot/page to principal, owner scope/policy, source revisions,
per-owner watermarks, observation time and complete/paginated/partial coverage.
Do not invent a global atomic watermark across sources. "Entire Maia" means an
explicitly authorized human/system read, not an unbounded global coordinator
prompt. Project and Workspace consumers still obey their discovery ceilings;
filter before traversal, aggregates, pages and export. Cursors expire/reset under
policy or source drift; inaccessible nodes cannot leak through edge endpoints.

Jev may score a bounded candidate subgraph, select an eligible focus/presentation
or assess proposed semantic relationships. It cannot manufacture new authoritative
nodes, ownership, dependency edges, health or completion. Model annotations carry
inference status, source/rubric/model identity, freshness and uncertainty separately
from recorded facts. Revalidate grants and relevant revisions before consuming
results; keep required blockers, approvals and failures regardless of ranking.
The [client presentation contract](../clients/architecture.md#adaptive-focus-and-presentation)
owns focus changes and rendering of admitted components.

## Session context graphs and linked journal views

**R1/R4/R10 target.** Each Session has a scoped context-graph projection over its
admitted history, requests, tasks/activations, artifacts, constraints, decisions,
feedback and provenance. Node owns the records, revisions and access rules; a
context graph is not an unlimited transcript copy or independent graph store.
Recorded relationships are facts. Jev-selected relevance and semantic links are
labeled, expiring, rebuildable annotations, never ownership or verified evidence.
Missing/redacted sources stay missing. A Session does not inherit the human
client's sidebar or another coordinator's graph; cross-scope results follow the
existing parent-mediated delegation boundary and permitted summaries.

Context preparation has one central path:

1. Bind the exact Session/owner, activation, source and policy revisions; filter
   authorized graph sources and pinned mandatory constraints before evaluation.
2. Retrieve a bounded candidate set deterministically. Jev selects/reweights permitted
   context against the current request; the reasoning LLM may propose missing
   questions, not new access. Invalid, ambiguous or stale answers abstain/block
   affected AI preparation; deterministic manual reads remain independent.
3. Compile the final model context in code with selected/omitted source references,
   reasons, token budget, inference provenance and relevant policy/rubric versions.
   Mandatory scope, unresolved approvals, blockers and shared constraints survive
   ranking. Freeze the manifest with the centrally admitted model/effort setup
   before each model call; models do not receive an unbounded mutable graph.
4. Revalidate source access, freshness and scope-sensitive caches at use/export.
   Revocation fences late reads and writes without claiming provider-side erasure.
   Update graph facts from committed events; retain semantic annotations only under
   explicit policy. Learning into durable knowledge/Skills follows its separate
   [learning contract](../maia-agent/coordinator-learning.md), not automatic graph promotion.

A [client focus snapshot](../clients/presentation-runtime.md#client-focus-graphs-and-input-binding)
is a separate ephemeral, device-bound input. It may name multiple open panels,
selected resources and recent navigation, but never changes grants, command targets
or authoritative Session facts. Bound size, age and scope before joining it to a
routing/evaluation request. Never propagate another client's focus or a broad
human view into a narrower coordinator context by default.

### One journal, linked input and execution views

Reuse the authoritative Node journal and existing observations/outbox. The **input
view** exposes accepted human requests and their routing/admission decisions; the
**execution view** exposes internal task requests, handoffs, worker/operation events,
results and feedback. They are linked queries/projections, not separate databases,
transcript copies or authorities. Preserve actor/origin lane, owner/Session,
request/message, branch, parent/causation/correlation, assignment/activation,
operation/idempotency/receipt, relevant revisions and source sequence references.
Only admitted supported fields become schema; no new public resource IDs are
established by these names. Input and execution can be read together without
reclassifying an internal follow-up as a new human instruction.

The work queue derives pending execution and dependencies; the feedback queue
derives pending user attention. Both checkpoint committed events and reconcile
with owning records after gaps/restart. Journal every admitted branch transition,
semantic decision provenance and feedback disposition, not raw tokens or audio.
Keep ordered source cursors, finite retention/pagination, bounded queue bytes/items,
visibility/retry/dead-letter policy and fair scope/client quotas. Unknown handoffs
and effects are reconciled before replacement work; delivered feedback is not
implicitly seen, read or explicitly acknowledged. A visibility timeout is not
permission to repeat an external effect. Revalidation after restart includes exact
identity, expiry, policy, target revisions and current source access.

Persist only permitted payloads or minimal references/digests. Submitted text follows
Session retention; voice transcripts remain opt-in and raw audio is not retained by
default. Graphs, journals and evaluation caches must not become transcript-retention
backdoors. Expired ephemeral speech context is unavailable, not silently restored
from hidden model logs. Sensitive-content retention and deletion apply to projections
and cache reuse as well as source records. The [Swarm contract](../maia-swarm/architecture.md#journal-driven-acknowledgements-and-feedback)
owns what to dispatch/show; Node records what actually happened.

## Live observability ownership

Node is the only source of the causal Session timeline and system health
projection. TUI, CLI, desktop, mobile, and voice consume
`observe.snapshot`/`observe.events`; none reads worker stdout, JSONL files, or
SQLite directly. The coverage invariant, required record classes, query family,
metrics, retention, SLOs, and incident behavior are defined in
[Maia operations](../operations.md#live-observability-contract).

For each turn a live observer can resolve, without content privileges:

```text
message -> Session revision -> activation -> attempt -> assignment/worker
        -> model/provider attempt -> tool/effect -> receipt -> terminal state
        -> event watermark -> JSONL projection watermark
```

If any required edge is missing, health is `blocked`, the timeline includes a
stable diagnostic, and consequential admission pauses. Best-effort renderer or
process logs can fail without hiding the authoritative transition because they
are not part of this chain.

## Durable data model

| Table                         | Keys/indexes                                                                    | Purpose                                 |
| ----------------------------- | ------------------------------------------------------------------------------- | --------------------------------------- |
| `actors`                      | PK actor; type/lifecycle indexes                                                | authenticated principal identity        |
| `devices`                     | PK device; unique public-key fingerprint; actor/revocation indexes              | local/remote client identity            |
| `authorization_grants`        | PK grant; actor/scope/capability/revision/expiry indexes                        | server-side authorization truth         |
| `capability_enablements`      | PK enablement; capability/scope/status/expiry indexes                           | risk-bearing feature admission          |
| `project_memberships`         | PK Project+actor; role/grant revision                                           | Project visibility and control          |
| `config_snapshots`            | PK; unique digest                                                               | frozen resolved configuration evidence  |
| `agent_definition_snapshots`  | PK; unique namespace/Agent/revision/digest                                      | immutable Agent definitions             |
| `agent_sessions`              | PK Session; revision; Project/status/parent indexes; partial unique active home | public durable aggregate                |
| `agent_session_relations`     | PK parent+child; unique child; root/Project indexes                             | acyclic lineage                         |
| `session_activations`         | PK activation; unique Session+sequence                                          | semantic activation                     |
| `activation_attempts`         | PK activation+attempt; assignment/epoch uniqueness                              | infrastructure attempts                 |
| `effect_ledger`               | PK effect; unique activation+tool-call                                          | effect intent/outcome/recovery evidence |
| `session_task_ledgers`        | PK Session; positive revision                                                   | task-ledger CAS boundary                |
| `session_tasks`               | PK Session+task; lifecycle/archive indexes                                      | Session-local work records              |
| `session_goals`               | PK goal; unique Session+goal revision; partial unique current per Session       | current and historical goal revisions   |
| `interactions`                | PK interaction; Session/actor/lifecycle/expiry indexes                          | questions and authority waits           |
| `interaction_responses`       | PK interaction; unique response idempotency key; answer digest                  | immutable accepted human answers        |
| `operation_previews`          | PK preview; actor/target/expiry indexes; normalized input digest                | immutable confirmation candidate        |
| `confirmation_consumptions`   | PK consumption; unique token digest and preview; command/receipt indexes        | one-time authorization evidence         |
| `session_processes`           | PK process; Session/activation/lifecycle indexes; supervisor identity unique    | supervised background process state     |
| `process_output_chunks`       | PK process+sequence; unique byte range; bounded retention index                 | ordered bounded process output          |
| `agent_messages`              | PK message; sender idempotency unique; recipient/lifecycle indexes              | durable inbox                           |
| `message_deliveries`          | PK delivery; message+recipient; claim/visibility/attempt indexes                | ack, retry, dead-letter                 |
| `projects`                    | PK Project; revision; unique canonical root                                     | admission lifecycle                     |
| `project_inventory_snapshots` | PK inventory digest; unique registry revision/source digest                     | applied user locator evidence           |
| `routines` / `routine_ticks`  | PK; tick unique Routine+revision+scheduledAt                                    | scheduler evidence                      |
| `session_assignments`         | PK Session+activation; active worker uniqueness                                 | fenced placement                        |
| `node_registrations`          | PK Node; revision/epoch; heartbeat index                                        | capacity inventory                      |
| `admission_queue`             | PK queue entry; unique activation; fairness/dequeue indexes                     | bounded scheduler input                 |
| `budget_reservations`         | PK reservation; owner/scope/expiry/status indexes                               | atomic capacity and cost                |
| `placement_plans`             | PK plan; Session/activation/revision indexes                                    | ranked placement evidence               |
| `handoffs`                    | PK handoff; assignment/epoch/lifecycle indexes                                  | fenced drain and transfer               |
| `connections_public`          | PK Connection; revision; unique name                                            | safe Connection projection              |
| `connection_grants`           | PK Connection+actor/Project; capability/revision/expiry indexes                 | exact credential-use authority          |
| `credential_leases`           | PK Connection+lease; expiry index                                               | refresh/active-use coordination         |
| `provider_attempts`           | PK attempt; activation/effect/Connection/provider-state indexes                 | normalized provider evidence            |
| `provider_usage_ledger`       | PK usage entry; unique provider request; reservation/settlement indexes         | tokens, spend, and budget settlement    |
| `provider_circuit_state`      | PK Connection+adapter+capability; revision/expiry                               | bounded fallback/backoff state          |
| `external_bindings`           | PK Session; unique adapter+remote identity                                      | external reconciliation                 |
| `a2a_peers`                   | PK peer; unique identity/card digest; grant/revocation indexes                  | admitted external peer identity         |
| `a2a_tasks`                   | PK internal task; unique peer+external task identity; Session/Project indexes   | A2A identity and update mapping         |
| `voice_sessions`              | PK voice Session; actor/transport/lifecycle/expiry indexes                      | redacted realtime control lifecycle     |
| `voice_turns`                 | PK voice Session+turn; proposal/confirmation/receipt indexes                    | causal voice turn and tool evidence     |
| `ordered_events`              | PK owner+sequence; unique event ID; Project/type/time indexes                   | canonical event rows                    |
| `trace_outbox`                | PK owner+sequence; projected/claim indexes                                      | JSONL projection                        |
| `trace_segments`              | PK segment; unique owner+range; digest indexes                                  | evidence manifest                       |
| `observation_partitions`      | PK topology+partition; next/committed/evidence watermarks                       | batch sequence allocation and health    |
| `observation_spool_segments`  | PK segment; partition/range/digest/state indexes                                | bounded diagnostic batch persistence    |
| `observation_processors`      | PK processor+version; schema/filter/criticality digests                         | admitted processor registry             |
| `observation_checkpoints`     | PK processor+partition; sequence/projection revision                            | replayable bulk-consumer progress       |
| `observation_saved_filters`   | PK filter; owner/revision/digest/expiry indexes                                 | bounded portfolio subscriptions         |
| `trace_exports`               | PK export; actor/query/redaction/destination/expiry indexes                     | non-authoritative export lifecycle      |
| `artifacts`                   | PK artifact; unique digest+Project; owner/expiry indexes                        | encrypted content metadata              |
| `retention_jobs`              | PK job; policy/watermark/status indexes                                         | purge and tombstone evidence            |
| `backups`                     | PK backup; unique manifest digest; status/time indexes                          | backup/restore evidence                 |
| `evaluations`                 | PK evaluation; unique result digest; subject/time indexes                       | frozen eval run/result                  |
| `maintenance_proposals`       | PK proposal; config/evidence digests; lifecycle/revision                        | advisory/safe actions                   |
| `command_receipts`            | PK command/receipt; operation/actor/time indexes                                | mutation evidence                       |

Foreign keys preserve Project/Session/activation ownership. Normal domain operations archive or tombstone instead of cascading deletion. Every aggregate has a positive CAS revision and created/updated timestamps.

## Migration from the current foundation

1. Inventory current schema version, `.maia/maia.json`, `~/.maia/agent`, Session/Turn/Run/Task/Dispatch/placement counts, open receipts, and transitional runtime identities; create a verified backup marker.
2. Add target tables and migrations side by side without changing current writers.
3. Backfill immutable snapshots and exact legacy-ID aliases. Existing Run/Task/Dispatch rows remain historical/internal projections; they are never silently reinterpreted as public Session-local tasks.
4. Enable bounded dual-read validation only and compare aggregate/event/receipt projections.
5. Cut over one protocol -> SDK -> CLI -> Node -> Pi worker vertical slice with a rollback reader marker.
6. Emit machine-readable replacement diagnostics for legacy commands/config during a bounded compatibility window.
7. Preserve legacy runtime-profile data and readers through packed-release, restart, backup, and restore tests; dormant Codex and Pi RPC activation implementations are already removed.

No migration rewrites user source config, deletes durable state, or adds a dependency without an explicit operation, preview, exact diff, backup marker, CAS, and receipt.

## Effect service map

```text
RequestAuthentication
OperationAuthorization
ProjectSnapshotRepository
ProjectInventoryRepository
AgentSessionRepository
ClientAttachmentRegistry
ActivationSupervisor
WorkerProcessSupervisor
EffectLedger
ReceiptStore
OrderedEventStore
TraceOutboxProjector
ObservationIngress
ObservationPartitioner
ObservationStore
ProjectionRunner
StreamBroker
ArtifactStore
EvaluationRunner
MaintenanceProposalStore
SecretResolver
ConnectionLease
A2AIngress
```

Every capability is an Effect service with explicit `Layer`, typed errors, interruption, `Scope`, and deterministic test implementations for clock, IDs, filesystem, process, provider, secret store, and transport.

## Repository implementation map

| Slice                | Protocol                               | Node                                        | Worker/Agent               | SDK/CLI                                  | Tests/migration                                 |
| -------------------- | -------------------------------------- | ------------------------------------------- | -------------------------- | ---------------------------------------- | ----------------------------------------------- |
| authenticated status | request context/errors                 | loopback API auth layer                     | none                       | status client                            | wrong credential, authority, restart            |
| one durable Session  | Session/activation/events/receipt      | repositories + supervisor                   | NDJSON worker              | session start/show/events                | migration, worker/Node crash                    |
| consequential tool   | workspace/process operation            | effect ledger + authorization               | wrapped tool               | model result envelope                    | duplicate/replay/unknown outcome                |
| observation plane    | observation/query/batch/cursor schemas | ingress + partitions + checkpoints + broker | bounded diagnostic batches | observe feed/pipeline + SDK subscription | burst, slow client, replay, gaps, policy revoke |
| trace projection     | trace schemas/export ops               | outbox/projector/artifact                   | safe event payload         | trace CLI                                | partial line, disk full, tamper                 |
| evaluation           | eval/proposal ops                      | frozen runner                               | evaluator-only activation  | eval/doctor CLI                          | injection, comparability, self-change denial    |
| placement            | assignment/lease ops                   | fenced manager                              | epoch echo                 | Swarm projection                         | stale writer, handoff                           |

## Delivery order

1. Replace transitional production activation with the packaged official-Pi worker.
2. Complete one durable native Session, activation, event, receipt, and restart-reconciliation slice.
3. Wrap one read tool and one consequential tool through the registry/effect ledger.
4. Add authenticated actor/Project request context to every existing Node surface.
5. Add JSONL outbox projection, integrity verification, retention, and trace CLI.
6. Add evaluation and proposal storage with evaluator isolation.
7. Qualify fenced placement for Swarm and external adapters.

## Verification matrix

| Capability         | Unit | Contract                      | Migration                | Crash/fault                | Security                            | E2E             | Performance          |
| ------------------ | ---- | ----------------------------- | ------------------------ | -------------------------- | ----------------------------------- | --------------- | -------------------- |
| auth/authorization | yes  | actor/Project schemas         | credential bootstrap     | Node restart/expiry        | wrong actor/Project/replay          | CLI status/list | request p95          |
| Session/effect     | yes  | operation/event/receipt       | legacy alias/backfill    | worker/Node kill each edge | stale epoch/unauthorized tool       | start/send/stop | activation/event p95 |
| process profile    | yes  | tool + profile schemas        | n/a                      | process tree loss          | path/network/env escape             | bounded command | RSS/output limits    |
| observation plane  | yes  | query/batch/cursor/checkpoint | observation tables/spool | queue/process/broker crash | cross-Project/content/cursor replay | feed/reconnect  | ingest/fan-out/lag   |
| traces             | yes  | record/export schemas         | outbox tables            | partial write/disk full    | ACL/redaction/tamper                | verify/export   | append/query p95     |
| evaluations        | yes  | frozen run/proposal           | eval tables              | evaluator disconnect       | poisoning/self-modification         | run/compare     | bounded sample       |

Release tests use deterministic fake layers. Live provider tests are opt-in conformance tests unless a release environment explicitly supplies credentials.

## Acceptance gates

- No unauthenticated, wrong-Project, expired, or replayed request reaches a domain service.
- A worker or Node crash at every activation/effect edge either proves safe replay/completion or yields `outcome-unknown`; no consequential effect is repeated by inference.
- Stale assignment epochs cannot append events, receipts, or trace rows.
- Session identity and receipts survive disposable worker loss and Node restart.
- Required trace evidence is either durable or the mutation fails closed.
- Any authorized Session is streamable without worker-side viewer state; adding
  subscribers does not increase worker emission or provider-stream latency.
- Slow clients and optional processors are isolated; authoritative records are
  complete, diagnostic loss produces an explicit gap, and required processors
  recover from durable checkpoints before admission resumes.
- Public DTOs contain no credentials, secret handles, raw provider bodies, hidden reasoning, environment dumps, or raw audio.
- Process tools are absent without an enforceable execution profile.
- Evaluation/maintenance inputs cannot broaden their own authority or modify source configuration.
- Protocol, SDK, CLI, Node, worker, event, JSONL, and documentation contracts agree mechanically.
