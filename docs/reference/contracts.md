# Maia normative contracts

## Status and authority

This document is the implementation contract for the target Maia platform. It
does not claim that every contract is implemented. It removes design ambiguity
so Protocol, CLI, SDK, Node, Agent, Swarm, Providers, voice, and future clients
can be implemented independently without inventing incompatible semantics.

Authority is intentionally narrow:

1. `packages/protocol` owns executable Effect schemas and the operation
   registry.
2. This document owns cross-domain invariants, schema requirements, versioning,
   and generation rules.
3. [`cli.md`](./cli.md) owns human command grammar and example projections.
4. Domain architecture documents own algorithms and lifecycle policy.
5. Generated help, JSON Schema, SDK types, and OpenAPI are projections. They
   never override the registry.

The repository and these local documents are the only target authority.
Published documentation must link to the same repository revision. Historical
`vllnt/maia-os`, Pi Config, Codex, and Pi CLI documents are migration evidence,
not implementation authority.

## Version and compatibility policy

The first target contract version is `maia.protocol/v1alpha1`. Alpha permits a
breaking change only when all of the following change atomically:

- the protocol registry digest;
- affected Effect schemas and fixtures;
- CLI, SDK, Node, worker, and documentation projections;
- a migration or an explicit refusal for persisted data;
- the compatibility matrix and release notes.

Every client handshake supplies:

```ts
interface ProtocolHelloV1 {
  readonly protocolVersions: ReadonlyArray<"maia.protocol/v1alpha1">;
  readonly clientKind:
    "cli" | "tui" | "sdk" | "desktop" | "mobile" | "voice" | "a2a" | "worker";
  readonly clientVersion: string;
  readonly registryDigest: `sha256:${string}`;
  readonly capabilities: ReadonlyArray<string>;
}
```

Node selects one exact version and returns its registry digest. A mismatched
digest is allowed only for operations whose descriptor digest is identical on
both sides. Otherwise the request fails with `protocol_incompatible` before
authorization or mutation.

An operation descriptor includes `since`, `stability`, and optional
`replacementOperationId`. Removal requires one minor release of machine-readable
deprecation diagnostics during alpha and two minor releases after v1 stable.
Unknown fields fail in security-, identity-, authority-, and mutation-bearing
objects. Read projections may ignore additive fields only when their schema
marks them as forward-compatible.

Supported mixed-version order is:

1. deploy a backward-readable Node;
2. migrate durable schemas;
3. deploy worker and SDK/CLI projections;
4. enable new operations;
5. remove the old reader only after restore and downgrade-refusal tests.

## Identifier and reference grammar

Identifiers are opaque ASCII strings with a type prefix and 128 bits of random
or deterministic idempotent entropy. They match
`^[a-z][a-z0-9-]{1,31}_[A-Za-z0-9_-]{16,128}$`. Public examples include
`project_`, `session_`, `activation_`, `attempt_`, `message_`, `routine_`,
`tick_`, `node_`, `attachment_`, `connection_`, `effect_`, `event_`,
`receipt_`, `artifact_`, and `evaluation_`.

Human definition references are never bare IDs:

```text
builtin:<id>
user:<id>
project:<project-id>/<id>
```

Agent, Skill, Routine, evaluator, result-contract, Connection, and executor
references use this grammar. Project-local CLI commands may accept a short ID
only after an exact `--project` resolves the namespace. JSON inputs always use
the fully qualified reference.

All revisions are positive safe integers. Mutation inputs name every aggregate
revision they depend on. Timestamps are UTC RFC 3339 with millisecond precision.
Durations are integer milliseconds. Digests use lowercase SHA-256 with the
`sha256:` prefix over canonical UTF-8 JSON or exact resource bytes.

## Configuration contracts

### User configuration

`~/.maia/config.jsonc` is parsed into `UserConfigV1`:

```ts
interface UserConfigV1 {
  readonly schemaVersion: "maia.user-config.v1";
  readonly swarm: {
    readonly administratorAgentRef: `user:${string}`;
    readonly defaultTimezone: string;
    readonly capacity: CapacityLimitsV1;
  };
  readonly defaults: {
    readonly connectionRef?: `user:${string}`;
    readonly modelRef?: string;
  };
  readonly observability?: ObservabilityPolicyV1;
}
```

`~/.maia/projects.jsonc` is parsed into
`UserProjectInventoryV1`. Each entry contains an opaque Node-owned `projectId`,
a portable human `projectKey`, canonical absolute `rootPath`, `workspaceKind`,
and optional Git identity:

```ts
interface ProjectInventoryEntryV1 {
  readonly projectId: string;
  readonly projectKey: string;
  readonly rootPath: string;
  readonly workspaceKind: "repository" | "directory";
  readonly repository?: {
    readonly normalizedRemote: string;
    readonly objectFormat: "sha1" | "sha256";
    readonly expectedHead?: string;
  };
}
```

The canonical root is resolved descriptor-first without following a final
symlink. The parent and file must be owned by the current OS user and not be
group/world writable. Duplicate canonical roots or duplicate repository
identity plus ref are rejected. A move or reclone is a relocation mutation;
editing the locator file never relocates a live Project.

### Project configuration

`<root>/.maia/config.jsonc` is parsed into `ProjectConfigV1`:

```ts
interface ProjectConfigV1 {
  readonly schemaVersion: "maia.project-config.v1";
  readonly projectKey: string;
  readonly defaults?: {
    readonly agentRef?: string;
    readonly connectionRef?: string;
    readonly modelRef?: string;
    readonly executorRef?: string;
  };
  readonly limits: CapacityLimitsV1;
  readonly context?: {
    readonly nestedAgentsMode?: "disabled" | "nearest-explicit";
    readonly maxInstructionTokens?: number;
    readonly maxSkillIndexTokens?: number;
  };
  readonly allowedConnections?: ReadonlyArray<string>;
  readonly allowedExecutors?: ReadonlyArray<string>;
  readonly maintenance?: {
    readonly enabled: boolean;
    readonly autoApplySafeChanges: boolean;
  };
  readonly retention?: RetentionPolicyV1;
}
```

`projectKey` matches `^[a-z][a-z0-9-]{1,63}$` and must equal the admitted
inventory entry. It is metadata, not authority or a globally unique ID. To keep
repository configuration portable, Project-local files may use
`project:self/<id>` for an Agent, Skill, Routine, or evaluator definition in
the same Project. Admission resolves it once to
`project:<opaque-project-id>/<id>`; `project:self` is invalid in API, event,
receipt, trace, or provider JSON.

`CapacityLimitsV1` closes every admission dimension:

```ts
interface CapacityLimitsV1 {
  readonly maxLiveSessions: number;
  readonly maxConcurrentActivations: number;
  readonly maxChildrenPerSession: number;
  readonly maxAgentDepth: number;
  readonly maxPendingRoutineTicks: number;
  readonly maxQueuedMessages: number;
  readonly maxInputTokensPerActivation: number;
  readonly maxOutputTokensPerActivation: number;
  readonly maxWallTimeMsPerActivation: number;
  readonly maxOutputBytesPerTool: number;
  readonly maxDailyCostMicros?: number;
  readonly currency?: "USD" | "EUR";
}
```

### Resolution and admission

Resolution order is fixed:

1. reviewed built-ins;
2. admitted user definitions explicitly referenced by the Project;
3. admitted Project definitions;
4. Agent definition;
5. activation-time narrowing.

There is no implicit shadowing. Duplicate fully qualified references are
errors. Project definitions cannot redefine `builtin:` or `user:` resources.
Every transitive resource is recorded in `ResolvedProjectSnapshotV1` with its
source scope, canonical locator, content digest, schema version, trust class,
and referenced capability-evidence digest. Missing or stale evidence makes the
candidate inadmissible.

Admission validates the candidate from opened file descriptors, creates one
canonical manifest, previews the exact diff, and commits the snapshot, Project
revision, ordered event, and receipt in one transaction. Managed activations
use the admitted snapshot ID. Local Agent mode uses the same compiler in memory
and reports `admission: "local-unmanaged"`.

## Operation registry

Every public read or mutation is one `OperationDescriptorV1`:

```ts
interface OperationDescriptorV1 {
  readonly operationId: string;
  readonly since: string;
  readonly stability: "alpha" | "beta" | "stable" | "deprecated";
  readonly replacementOperationId?: string;
  readonly owner: "protocol" | "node" | "swarm" | "provider";
  readonly availability: ReadonlyArray<
    "cli" | "tui" | "sdk" | "model" | "voice" | "a2a"
  >;
  readonly inputSchemaRef: string;
  readonly outputSchemaRef: string;
  readonly errorSchemaRef: string;
  readonly risk: "read" | "reversible" | "consequential" | "destructive";
  readonly authorizationScope: string;
  readonly revisionFields: ReadonlyArray<string>;
  readonly idempotency: "none" | "optional" | "required";
  readonly confirmation: "none" | "required";
  readonly effectClass:
    "none" | "native-idempotent" | "native-reconcilable" | "external-uncertain";
  readonly eventTypes: ReadonlyArray<string>;
  readonly receipt: boolean;
  readonly stream?: {
    readonly mode: "snapshot" | "events" | "snapshot-then-events";
    readonly cursorSchemaRef: string;
    readonly resetSchemaRef: string;
  };
  readonly redactionPolicyRef: string;
}
```

The registry rejects duplicate operation IDs, semantic aliases with overlapping
mutation ownership, missing schemas, model/voice exposure without an explicit
policy, mutations without receipts, and consequential operations without
idempotency and confirmation.

### Capability enablement

Risk-bearing adapters and execution profiles are controlled by one durable
registry object:

```ts
interface CapabilityEnablementV1 {
  readonly enablementId: string;
  readonly capabilityId: string;
  readonly ownerActorId: string;
  readonly scopeRefs: ReadonlyArray<string>;
  readonly adapterDigest: string | null;
  readonly schemaDigest: string;
  readonly policyDigest: string;
  readonly evidenceRefs: ReadonlyArray<string>;
  readonly reason: string;
  readonly status: "enabled" | "revoked" | "expired";
  readonly expiresAt: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}
```

`scopeRefs` contains 1..32 exact typed actor, Project, Connection, peer, Node,
or execution-profile references. Empty or wildcard scope is invalid. The
registry owns the closed capability IDs and their required evidence. Only a
human local administrator may enable a capability; a narrower authorized owner
may revoke it. Expiry and revocation are monotonic. Re-enablement creates a new
record rather than mutating history.

## Mutation, preview, confirmation, and receipt

`operation.preview` accepts an exact operation ID and canonical candidate
input. It authorizes the actor, resolves targets, validates revisions, and
returns:

```ts
interface OperationPreviewV1 {
  readonly previewId: string;
  readonly operationId: string;
  readonly normalizedInputDigest: `sha256:${string}`;
  readonly actorId: string;
  readonly deviceId: string;
  readonly targets: ReadonlyArray<{
    readonly targetType: string;
    readonly targetId: string;
    readonly expectedRevision: number;
  }>;
  readonly risk: "reversible" | "consequential" | "destructive";
  readonly summary: string;
  readonly expiresAt: string;
  readonly previewRevision: number;
}
```

`confirmation.issue` is allowed only to an authenticated human client. It
binds the preview, actor, device, exact digest, targets, revisions, and expiry.
`confirmation.consume` and the target mutation execute in the same Node
transaction. Speech and model tools may request a preview but cannot issue or
consume confirmation proof.

All mutation retries reuse `commandId`. Its uniqueness key is
`actorId + operationId + commandId`; a different normalized input with the same
key returns `idempotency_conflict`. Keys and receipts are retained at least as
long as the affected aggregate and never less than 30 days.

```ts
interface OperationReceiptV1 {
  readonly schemaVersion: "maia.receipt.v1";
  readonly receiptId: string;
  readonly commandId: string;
  readonly operationId: string;
  readonly actorId: string;
  readonly projectId?: string;
  readonly normalizedInputDigest: `sha256:${string}`;
  readonly outcome: "applied" | "rejected" | "reconciled" | "outcome-unknown";
  readonly targets: ReadonlyArray<{
    readonly targetType: string;
    readonly targetId: string;
    readonly priorRevision?: number;
    readonly resultRevision?: number;
    readonly disposition: string;
  }>;
  readonly eventIds: ReadonlyArray<string>;
  readonly effectIds: ReadonlyArray<string>;
  readonly evidenceDigest: `sha256:${string}`;
  readonly createdAt: string;
}
```

## Events, traces, and cursors

Every durable transition emits `EventV1` in the owning aggregate transaction:

```ts
interface EventV1<TType extends string = string, TPayload = unknown> {
  readonly schemaVersion: "maia.event.v1";
  readonly eventId: string;
  readonly eventType: TType;
  readonly ownerType: string;
  readonly ownerId: string;
  readonly ownerSequence: number;
  readonly aggregateRevision: number;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly activationId?: string;
  readonly attemptId?: string;
  readonly actorId?: string;
  readonly causationId: string;
  readonly correlationId: string;
  readonly classification: "public" | "operator" | "project" | "sensitive";
  readonly occurredAt: string;
  readonly payload: TPayload;
}
```

Owner sequence is gap-free. Cross-owner order is not inferred from clocks;
correlation and causation IDs express relationships. A stream cursor is an
opaque signed encoding of owner, last sequence, filter digest, and expiry.
Expired or compacted cursors return `cursor_reset_required` plus a fresh bounded
snapshot descriptor. Clients never guess a sequence.

`TraceEventV1` is a redacted evidence projection of an Event, effect, model
stream item, tool call, provider attempt, or operational diagnostic. It always
contains correlation IDs and the source event/effect/receipt ID when one exists.
It never contains credentials, authorization headers, hidden reasoning, raw
environment dumps, raw audio, or unbounded tool/provider payloads.

All application-facing live streams use the observation contract:

```ts
type ObservationDomainV1 =
  | "agent"
  | "swarm"
  | "node"
  | "provider"
  | "voice"
  | "a2a"
  | "security"
  | "storage"
  | "scheduler";

type JsonValueV1 =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<JsonValueV1>
  | { readonly [key: string]: JsonValueV1 };

interface ObservationRecordV1 {
  readonly schemaVersion: "maia.observation.v1";
  readonly observationId: string;
  readonly domain: ObservationDomainV1;
  readonly importance: "authoritative" | "diagnostic";
  readonly eventType: string;
  readonly nodeId: string;
  readonly nodeEpoch: number;
  readonly partitionId: number;
  readonly partitionSequence: number;
  readonly ownerType: string;
  readonly ownerId: string;
  readonly ownerSequence: number | null;
  readonly projectId: string | null;
  readonly sessionId: string | null;
  readonly activationId: string | null;
  readonly attemptId: string | null;
  readonly effectId: string | null;
  readonly commandId: string | null;
  readonly receiptId: string | null;
  readonly connectionId: string | null;
  readonly causationId: string;
  readonly correlationId: string;
  readonly classification: "public" | "operator" | "project" | "sensitive";
  readonly occurredAt: string;
  readonly observedAt: string;
  readonly schemaRef: string;
  readonly payloadDisposition: "inline" | "artifact" | "redacted";
  readonly payload: JsonValueV1;
  readonly artifactRef: string | null;
  readonly coalescedRecordCount: number;
  readonly droppedRecordCountBefore: number;
}

interface ObservationQueryV1 {
  readonly domains: ReadonlyArray<ObservationDomainV1>;
  readonly importance: ReadonlyArray<"authoritative" | "diagnostic">;
  readonly projectIds: ReadonlyArray<string>;
  readonly sessionIds: ReadonlyArray<string>;
  readonly eventTypes: ReadonlyArray<string>;
  readonly classifications: ReadonlyArray<
    "public" | "operator" | "project" | "sensitive"
  >;
  readonly includeContent: boolean;
  readonly limit: number;
}

interface ObservationWatermarkV1 {
  readonly topologyRevision: number;
  readonly partitionSequences: ReadonlyArray<{
    readonly partitionId: number;
    readonly sequence: number;
  }>;
  readonly evidenceProjectedThrough: ReadonlyArray<{
    readonly partitionId: number;
    readonly sequence: number;
  }>;
  readonly coverage: "complete" | "degraded" | "reset-required";
}

interface ObservationBatchV1 {
  readonly records: ReadonlyArray<ObservationRecordV1>;
  readonly resolvedFilterDigest: string;
  readonly watermark: ObservationWatermarkV1;
  readonly coalescedRecordCount: number;
  readonly droppedRecordCount: number;
  readonly heartbeat: boolean;
}

interface ObservationSnapshotV1 {
  readonly records: ReadonlyArray<ObservationRecordV1>;
  readonly resolvedFilterDigest: string;
  readonly watermark: ObservationWatermarkV1;
  readonly generatedAt: string;
  readonly truncated: boolean;
}

type ObservationCursorV1 = string & {
  readonly ObservationCursorV1: unique symbol;
};
```

Empty filter arrays mean “all authorized values” only for reads; they never
grant authority. Node intersects the query with current actor grants and returns
the resolved filter digest. `includeContent` is independently authorized and
defaults to `false`. The opaque `ObservationCursorV1` signs Node/epoch,
topology revision, resolved filter digest, authorization-policy revision,
watermark vector, issue/expiry time, and actor/device audience. It is invalid
for another filter, actor, device, or policy revision.

`ObservationBatchV1` contains 1..128 ordered records from one or more logical
partitions, or zero records only when `heartbeat: true`. It includes the
post-batch watermark and coalescing/gap counters. Order is defined only within
one partition or by owner causation; array position does not invent
cross-partition causality.

Internal bulk consumers persist:

```ts
interface ObservationProcessorCheckpointV1 {
  readonly processorId: string;
  readonly processorVersion: string;
  readonly partitionId: number;
  readonly acknowledgedSequence: number;
  readonly inputSchemaDigest: string;
  readonly projectionRevision: number;
  readonly state: "running" | "lagging" | "blocked" | "rebuilding";
  readonly updatedAt: string;
}

interface ObservationProcessorDescriptorV1 {
  readonly processorId: string;
  readonly processorVersion: string;
  readonly criticality: "required" | "optional";
  readonly domains: ReadonlyArray<ObservationDomainV1>;
  readonly importance: ReadonlyArray<"authoritative" | "diagnostic">;
  readonly eventTypes: ReadonlyArray<string>;
  readonly inputSchemaDigest: string;
  readonly outputSchemaRefs: ReadonlyArray<string>;
  readonly checkpointVersion: number;
  readonly maxBatchRecords: number;
  readonly maxBatchBytes: number;
  readonly maxAttempts: number;
  readonly retryBackoffMs: number;
  readonly deadLetter: "block" | "quarantine-and-continue";
  readonly allowedOperationIds: ReadonlyArray<string>;
}
```

Processor delivery is at least once. Projection writes and checkpoint advance
commit atomically; processors are idempotent by processor, partition, and
sequence. A required processor uses `deadLetter: "block"`; an optional processor
may quarantine a bounded batch and emit a diagnostic. Processor output is a
projection or one of its explicitly allowed normal operation requests, never an
unreceipted domain mutation.

A descriptor has 1..16 domains; empty `eventTypes` means every authorized type
inside those domains. Batch limits cannot exceed 128 records or 512 KiB,
`maxAttempts` is 1..10, retry backoff is 100..60000 ms, and at most 32 operation
IDs may be requested. Descriptor admission pins its digest, implementation
digest, owner, capability evidence, and revision outside Project configuration.

Required evidence is never sampled. Best-effort debug logs may be sampled and
must publish dropped-record counters. A consequential transition whose required
event/receipt/outbox row cannot commit fails. JSONL projection lag degrades
health but does not invalidate the already committed receipt; the outbox must
catch up before retention or backup can advance its watermark.

## Lifecycle baseline

Every lifecycle implementation uses a registry-owned transition table with
caller, preconditions, expected revisions, event, receipt, timeout, and recovery
path. The closed top-level states are:

| Aggregate   | States                                                                                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project     | `candidate`, `admitted`, `active`, `held`, `draining`, `archived`                                                                                                      |
| Session     | `created`, `queued`, `starting`, `running`, `idle`, `waiting`, `blocked`, `stopping`, `outcome-unknown`, `reconciling`, `completed`, `failed`, `cancelled`, `archived` |
| Activation  | `admitted`, `queued`, `assigned`, `starting`, `running`, `waiting`, `interrupting`, `outcome-unknown`, `reconciling`, `succeeded`, `failed`, `cancelled`, `blocked`    |
| Effect      | `planned`, `started`, `succeeded`, `failed`, `outcome-unknown`, `reconciled`                                                                                           |
| Message     | `accepted`, `available`, `claimed`, `processed`, `dead-letter`, `expired`                                                                                              |
| RoutineTick | `scheduled`, `admitted`, `dispatching`, `session-linked`, `completed`, `skipped`, `coalesced`, `blocked`, `failed`, `cancelled`, `outcome-unknown`, `reconciling`      |
| Attachment  | `open`, `closing`, `closed`, `expired`, `revoked`                                                                                                                      |
| Connection  | `pending`, `active`, `degraded`, `revoked`, `logged-out`                                                                                                               |

Terminal or archived parents cannot create children. `waiting` means the
activation has intentionally yielded for a registered interaction, message, or
timer. `blocked` means policy or evidence prevents progress and requires a
recorded unblocker. `idle` means no activation owns the Session lease.

## Worker protocol

The managed Pi worker protocol is length-bounded NDJSON over inherited pipes.
Every frame contains `protocolVersion`, `workerVersion`, `requestId`, monotonic
`sequence`, and one discriminated type:

```text
hello | initialize | initialized | prompt | event | tool-call | tool-result
observation-batch | interrupt | interrupted | heartbeat | shutdown | terminal
error | ack
```

Limits are 1 MiB per frame, 16 KiB instruction/message content, 64 KiB inline
tool result, 256 unacknowledged authoritative event frames, and one diagnostic
queue bounded to 2,048 records or 8 MiB. `observation-batch` carries at most 128
diagnostic records or 512 KiB and is offered without waiting for a client.
Larger values become artifact references. Initialization must finish in 15
seconds. Heartbeats occur every 5 seconds; three misses fence the worker.
Graceful interrupt has 10 seconds, then process-group terminate has 5 seconds
before kill. A worker restart always creates a new attempt and cannot reuse an
assignment epoch.

`initialize` contains one immutable `AgentActivationV1`, admitted history,
resolved tool manifest, provider credential handle with expiry, and execution
profile. It contains no Node database handle or ambient Pi state. Pi SDK message,
stream, usage, tool call, interruption, compaction, and provider errors are
normalized before leaving the adapter. Authoritative `event` frames reference
the owning operation/effect and are replayed by request/sequence. Diagnostic
records coalesce into `observation-batch`; saturation is reported in the next
accepted batch and Node emits an authoritative gap. Worker stdout is
protocol-only. Stderr is a bounded crash/bootstrap fallback and is not the live
application feed.

## Artifact and data lifecycle

Artifacts are immutable, content-addressed encrypted blobs with a metadata row:

```ts
interface ArtifactV1 {
  readonly artifactId: string;
  readonly digest: `sha256:${string}`;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly classification: "operator" | "project" | "sensitive";
  readonly projectId: string;
  readonly ownerType: string;
  readonly ownerId: string;
  readonly encryptionKeyId: string;
  readonly provenance: ReadonlyArray<string>;
  readonly createdAt: string;
  readonly expiresAt?: string;
}
```

Imports reject private-network URLs, redirects across policy boundaries,
unsupported media types, digest mismatch, archive traversal, malware, detected
credentials, and policy-exceeding size. Download authorization is checked at
request time. Garbage collection requires a preview, reference scan, tombstone,
and receipt.

`RetentionPolicyV1` specifies TTL per event, trace, artifact, transcript,
evaluation, export, and receipt class; legal hold; encryption-erasure behavior;
and whether a digest/tombstone may remain. Raw audio retention is always false
in v1. Redaction occurs before persistence or external transmission. A failed
required redaction fails closed.

## Generation and conformance

The registry generates or mechanically checks:

| Artifact                          | Source                                           |
| --------------------------------- | ------------------------------------------------ |
| Effect request/result/error types | operation descriptors and referenced schemas     |
| CLI grammar metadata              | operation descriptors plus CLI presentation file |
| `maia help --json`                | registry plus implementation capability manifest |
| SDK methods                       | operation descriptors                            |
| model action schemas              | eligible descriptors plus Agent policy           |
| voice action schemas              | eligible descriptors plus Voice policy           |
| event and receipt catalogues      | descriptor event/receipt metadata                |
| OpenAPI                           | descriptors explicitly exposed over HTTP         |

Required repository commands are:

```sh
maia contract generate
maia contract check --json
maia contract fixtures verify
```

Until these commands are implemented, the corresponding roadmap slice remains
`Blocked`; handwritten projections cannot be labelled implemented.

Each operation fixture contains valid input/output, every typed error class,
preview/confirmation when applicable, emitted events, receipt, redaction scan,
idempotent replay, stale-revision rejection, and cross-version decode. Every
vertical slice changes registry, service, SDK/CLI, docs, fixtures, and tests in
one change.

Observation fixtures additionally cover snapshot-then-events, aggregate
filters, 32-partition watermark vectors, owner causality, duplicate batches,
processor checkpoint atomicity, restart replay, diagnostic coalescing and gap,
slow-consumer disconnect, cursor expiry/reset, authorization-policy revision,
content-grant denial, Node epoch change, loopback WebSocket/remote WSS schema
equivalence, and compatibility-IPC parity while the older local transport is
retained.
