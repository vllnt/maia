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

## Durable native Agent Session

An Agent Session is one stable Maia aggregate. Pi worker process IDs, Pi in-memory Session IDs, and provider request IDs are implementation references only.

Required fields include:

- Agent Session, Project, Agent definition snapshot, and optional parent/root IDs;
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

Acquire, renew, drain, release, expiry, and handoff are CAS operations. Every event/effect writer carries the current epoch. Stale epochs fail. `uncertain` assignment state preserves exclusivity until positive cleanup or expiry reconciliation. Swarm plans placement; Node enforces the assignment locally.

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
