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

## Workspace and Execution Environment naming

**Approved target vocabulary and migration requirement, not implemented API names.**
Workspace exclusively means the organizational parent of Projects. A Project owns
focused work, knowledge and workers. Execution Environment means its checkout,
Git worktree or separately admitted private working directory; Execution Node is
the hosting computer/server, and Execution Profile is the permission/containment
policy. The latter three describe execution resources, not extra organizational
levels. A working directory or worktree is not a sandbox.

| Meaning                  | Current compatibility contract                                     | Future versioned contract                   |
| ------------------------ | ------------------------------------------------------------------ | ------------------------------------------- |
| Organizational Workspace | `container.*`; `containerId`; existing `container_*` IDs           | `workspace.*`; organizational `workspaceId` |
| Execution Environment    | `workspace.*`; execution `workspaceId`; existing `workspace_*` IDs | `environment.*`; `environmentId`            |

Use **Workspace** and **Execution Environment** in new product vocabulary, not
**Container**, **Execution Workspace**, or a second **ProjectEnvironment** concept.
Historical/source references may retain those names when explicitly labelled.
Current CLI commands, SDK bindings, schema types, fields, owner discriminants and
IDs keep their current meaning until the migration qualifies; this document does
not export `environment.*` operations or repurpose existing `workspace.*` methods.

The namespace collision requires an explicit compatibility decision and fixtures
before implementation, under the [version policy](#version-and-compatibility-policy):

- Freeze the exact old/new operation, field, owner and identity mappings in the
  protocol registry. Bind dispatch to the negotiated version and descriptor
  digest; never guess organizational versus execution meaning from a display
  name, prefix alone, current UI focus or fallback alias. An unversioned
  `workspace.*` request must never silently change target kind. Unsupported
  clients/contracts fail before effects.
- Preserve existing organizational and execution IDs, Project memberships,
  repositories, filesystem identities, Session/assignment references, grants,
  history, events and receipt payloads. Do not rewrite ID prefixes or reinterpret
  execution rows as organizations. Define version-aware identity validation for
  retained IDs; new-ID allocation and any storage migration/refusal are explicit
  contract decisions, not inferred from the new nouns. Keep one Node-owned writer.
- Preserve the exact operation/input/revision binding of stored confirmations and
  receipts. Reconcile retries under their original contract and idempotency key;
  never translate a pending proof into authority for the new namespace or execute
  it again. If an old contract cannot safely resume, return an explicit refusal
  with a receipt-reconciliation path, not a fresh command or guessed success.
- Deliver protocol → SDK → Node → CLI → applicable agent/voice/client projections,
  with mechanically checked parity and mixed-version tests. Follow the existing
  deprecation window; expose new command/tool names only after their registry and
  handlers qualify. Keep old help/source labels identified as compatibility names.
- Test empty and populated disposable databases, identity/history preservation,
  concurrent old/new readers and commands, stale/expired proofs, duplicate and
  lost-response retries, wrong-kind IDs, unsupported-version refusal, rollback,
  restore and downgrade refusal. Freeze backup/recovery before any separately
  authorized live migration. Naming is not evidence of runtime isolation or
  release qualification.

[Roadmap R1b](../../ROADMAP.md#r1b--workspace-and-execution-environment-naming)
owns scheduling; PF-25/DF-25 own acceptance. Existing supported contracts remain
usable while this work is scheduled with dependent schema work, not as an
immediate blanket rename.

## Ordinary Workspace Session ownership

**Required R3 target, not current runtime support.** An organizational Workspace
can own multiple ordinary Sessions, including when it has zero Projects. Creating,
listing, inspecting and reopening those conversations requires no Project,
repository, checkout or Execution Environment and does not provision a coordinator.
A Workspace coordinator/home Session is optional and separate from ordinary
conversations; disabling it must not disable ordinary Session operations.

- Every Session has exactly one closed global, Workspace or Project owner,
  independent of its coordinator/ordinary designation. A Workspace-owned Session
  binds the exact organizational Workspace identity, not a Project ID or a legacy
  execution `workspaceId`. Ownership is not inferred from navigation, a role name,
  parent Session or repository path. Reject conflicting/forged owner combinations.
- Multiple ordinary Sessions under the same owner and Agent definition remain
  distinct. Canonical home-Session uniqueness applies only to an explicitly
  designated home Session. Separate create commands yield separate ordinary
  identities; an exact retry reconciles its original command and receipt.
- Bind grants, history and activation context to the authenticated principal,
  exact owner and Session. Same-Workspace membership does not authorize reading
  another conversation or reusing its provider history, private context, tool
  grants or Session-dependent caches. Shared Workspace knowledge is retrieved
  through its explicit grants and admitted learning policy, not by silently
  merging Session histories or inheriting coordinator authority.
- Persist identity, owner, messages, revisions, receipts and history across
  disconnect/restart. Reopening history is a read, not implicit model activation
  or archived-Session restoration; continuation follows the admitted lifecycle.
  Navigation, adding a Project or delegating work must not reparent a conversation.
  Project-specific execution uses a separately authorized Project-owned Session
  through parent-mediated delegation; the Workspace Session keeps its identity.
- Session metadata creation neither starts a worker nor grants filesystem,
  process, network or provider access. Conversation-only activation needs its own
  admitted owner-aware configuration, context, provider/export/budget grants and
  supervised runtime. No Project configuration, ambient working directory,
  synthetic Project or hidden environment may be used to satisfy old requirements.
  Private Node runtime storage is not a Project Execution Environment or worker
  filesystem grant. Shell/file/process operations stay unavailable without their
  separately qualified environment and containment contracts.
- Extend protocol → SDK → Node → built CLI → applicable agent/voice/client
  projections through the existing Session owner, not a second chat backend.
  Preserve old Project Session IDs, owner bindings, history, events and receipts.
  Coordinate field/version mappings with the [R1b naming contract](#workspace-and-execution-environment-naming);
  current Project-required Session schemas and legacy execution `workspaceId`
  keep their meaning. Unsupported owner/operation combinations fail closed until
  the matching schema, storage, authorization and surface contracts qualify.

R3 and PF-03/PF-22 with DF-22 own delivery and acceptance, including an empty
Workspace with two ordinary Sessions and no coordinator. These requirements do
not admit a new operation name, live migration, provider call or execution profile.

## Coordinator ownership and evaluation extensions

**Required target extensions, not current executable schemas.** Protocol owns the
closed global/Workspace/Project owner variants and authenticated Session/principal
binding before those scopes can activate. A Workspace currently retains a `container_*`
organizational identity, not an existing `workspace_*` Execution Environment.
The naming migration above must preserve these distinct scopes. Existing Project
IDs, histories and receipts must remain readable; freeze preserving migration or
explicit unsupported-activation refusal. Project-only examples below cannot be
silently widened or satisfied by an all-powerful synthetic operator Project.

The [Swarm ownership contract](../maia-swarm/architecture.md#coordinator-ownership-and-visibility)
defines distinct principals, discovery ceilings and parent-mediated delegation.
Effective access is the intersection of the owner ceiling, current grants and
operation policy, never a union with the human's broader rights. Apply before
catalog/search/list/count/pagination, graph traversal, error projection and model
export. Project siblings and other Workspaces cannot be exposed by a generic
bridge grant. Delegation links a parent-owned request with recipient-owned work;
it is not a cross-Project child Session with inherited authority. Freeze exact
identities, disclosure rights, revision/expiry, correlation-safe projections,
idempotency, receipts and cancellation semantics in the owning message/Session
contracts. No new graph/workflow resource is implied.

The [semantic evaluation contract](../maia-node/architecture.md#shared-semantic-evaluation)
requires one registry slice for bounded state and named Choice/Score/Boolean
questions, typed complete answers, provider-specific uncertainty, errors, owner/
export/budget admission and effect/receipt reconciliation. Internal services,
SDK/CLI and granted coordinator/bot tools share the same authority boundary;
execution-worker projections omit direct evaluation access. Provider spending and
export are not an ordinary free read; configuration admission and repeated-call
policy must be explicit. Operational questions remain separate from Agent/Routine
`EVAL.md` evaluation runs. No operation ID or callable tool is reserved by prose.

Graph snapshots extend the existing observation contracts with observed entities,
relationships, source revisions, per-owner watermarks and coverage. Semantic
annotations and UI proposals are separate advisory data; no model may create
ownership, dependency or lifecycle facts. Protocol freezes finite bounds and
surface parity before clients consume them. Required qualification is PF-22–PF-24 /
DF-22–DF-24 in the [portfolio suites](../clients/portfolio-dogfood.md).

## Routing, context and feedback contracts

**Planned protocol obligations, not registered operations or implemented schemas.**
[Swarm](../maia-swarm/architecture.md#router-first-execution-and-attention) owns
routing/attention policy; [Node](../maia-node/architecture.md#session-context-graphs-and-linked-journal-views)
owns journal/context state; [presentation](../clients/presentation-runtime.md#client-focus-graphs-and-input-binding)
owns device signals. Extend their existing primitives in protocol → SDK → Node →
CLI → applicable agent/voice/client order. Exact operation names remain registry-owned.

Freeze versioned, closed Effect Schemas and parity tests for:

- Input origin lanes: human request, coordinator task request, worker event and
  feedback. Authenticate provenance server-side; source/parent/branch and message
  identity preserve causality but never manufacture human authority.
- Bounded plans over existing operations/destinations, explicit dependencies,
  shared constraints, acceptance and cumulative limits. Validate grants, typed
  inputs, revisions, expiry, normalized digest, idempotency and required confirmation.
- Work/feedback queue projections and acknowledgements: actual received/queued/
  handoff/running/result evidence, unknown outcomes, source sequences, checkpoint/
  restart behavior, finite quotas and typed overload. A receipt is not proof of
  execution or user attention; delivery/seen/explicit acknowledgement are distinct.
- Scoped Session graph facts and separately labeled semantic annotations, source
  coverage/revisions, retrieval/context manifests and mandatory retained constraints.
  Freeze central model/effort policy and selected supported setup before model use.
- Ephemeral client focus snapshots with exact authenticated device/view/Session,
  selection generation, allowed typed signals, observed age, TTL and input binding.
  No global focus, silent retargeting, draft export or retention-policy bypass.
- Advisory work/attention scores and feedback decisions with rubric/model/source
  identity, freshness, channel consent, bounded deferral/grouping/deduplication and
  exact originating request/client. Event, time and context triggers reuse existing
  Node services. Preserve mandatory visibility and required replies regardless of
  relevance; no score grants authority or certifies success.
- AI readiness and invalid/stale/denied/over-budget/unavailable states. Required
  LLM/Jev failure blocks affected automation, not manual controls or reconciliation.
  Resume/retry reconciles existing identities and revalidates policy; never invent
  another paid attempt or provider under an implicit fallback.

SDK methods return validated typed objects. Node transports serialize those
contracts as JSON; CLI projects human output or supported `--json`/`--jsonl` modes.
UI clients consume SDK observations/results, never parse CLI output or raw worker
logs. Every new operation declares applicable exposure, risk, authorization,
events, errors and receipt policy; fields in this plan do not reserve API names.
PF/DF-29 covers the composed behavior without replacing component contract tests.

## Client presentation contracts

**User-approved R9a/R10 target, not registered operations or executable schemas.**
Node owns versioned, bounded json-render-compatible presentation output through
the public SDK. [Presentation runtime](../clients/presentation-runtime.md) owns
product composition, the view/API map and failure/performance requirements;
this section owns the protocol admission requirements. A catalog is presentation
vocabulary, not a second operation registry or authorization source.

Freeze exact request/result/error/event schemas and SDK bindings before use:

- Authenticate user/device/client server-side and bind Node identity/epoch,
  exact owner/target set, applicable Session, view/request identity, catalog
  version/digest, policy revision and selection generation. Do not trust caller
  identity claims, implicit global focus or client capability declarations as
  grants. Global Maia is user-level within this authority, not a synthetic Project.
- One shared schema/catalog supports separate client view instances. Bound
  initial specs and incremental patches by bytes, nesting, component/reference
  count, opcodes, paths, sequence and base revision. Freeze explicit cancellation,
  end/error, version refusal, gap/resnapshot and catalog-negotiation semantics.
  Unsupported or incomplete specs cannot partially enable actions; preserve a
  compatible safe view or return explicit unavailability. No UI `eval`, dynamic
  imports, arbitrary URLs or hidden on-render business operations.
- Keep authoritative resource snapshots/observations in a read-only projection
  separate from presentation data. A spec cannot overwrite lifecycle, grants,
  health, coverage, SDK authentication, mutation targets or receipt/confirmation
  fields. Bind resource references to authorized source revisions and content
  policy; inferred annotations remain advisory. A patch is not a domain mutation.
- Trusted shell, target, confirmation and receipt components are authored with
  protected inputs and placement. Model-generated specs cannot supply their
  proofs or masquerade as trusted chrome. Registered UI actions map mechanically
  to admitted operation IDs and re-enter ordinary validation/confirmation/CAS/
  idempotency/receipt handling; visibility is not invocation authority.
- Apply owner/export/retention policy before Jev, cache lookup, query/count/graph
  traversal and output. Cache equivalence includes exact authorized audience,
  policy and source revisions, request/rubric and catalog digests. Recheck on
  delivery/action; revocation invalidates queued work and retained hidden data.
  Cancelling one subscriber cannot cancel another's admitted shared computation.
- Freeze finite per-view/client/principal/global admission, queue, CPU/memory,
  model-budget and concurrent-job limits; excess clients cannot consume control/
  lease/receipt reserves. Slow or malformed consumers receive typed local
  saturation/reset without backpressuring worker execution or healthy consumers.
  UI disconnect releases UI resources, not accepted durable work. Unknown mutation
  outcomes reconcile the original command; no automatic redispatch on reconnect.
- Effect Schema/protocol is canonical. Qualify renderer-catalog schema compatibility
  without handwritten duplicate operation validators. Effect owns compilation/
  stream boundaries, cancellation and resources; json-render example fetch hooks
  or generation endpoints cannot create an alternate product request boundary.

This documentation does not introduce presentation operation names, worker stop
aliases, new owner support or rich graph exports. Current envelopes, resource
schemas and `container.*`/execution `workspace.*` meanings remain unchanged.
R9a freezes the exact versioned delta in protocol -> SDK -> Node -> headless
contract fixtures -> applicable projections, preserving CLI-first business
operations. PF-27/DF-27 and PF-28/DF-28 require parity, malformed/stale/foreign-client
rejection, voice/target races, UI/process faults and measured multi-client fairness.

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

## Schema-only inspection

**Approved target, not implemented CLI behavior.** Normal resource commands are
the user interface; schema inspection is an option on the same registered command,
not a requirement to learn or invoke a separate `contract` family. The owning
CLI grammar is projected from the registry under the rules below. R1 and
PF-26/DF-26 own delivery and qualification.

- `--schema` means `--schema=output`. The only explicit values are `input` and
  `output`, using `--schema=input` or `--schema=output`; no spaced optional value
  or extra variants are implied. `--json` is accepted but redundant. Schema mode
  requires only a known registered command path, not its normal target IDs,
  revisions, command IDs, confirmation material or required input.
- Resolve schema mode after bounded command-path parsing but before execution
  argument requirements, stdin reads, configuration/profile/credential discovery,
  SDK transport creation or Node bootstrap. It emits the installed CLI's bundled
  public schema, offline. It must never execute the command, connect to/start
  Node, contact a provider/network endpoint, load runtime plugins, query live
  permissions/targets, reserve IDs, issue confirmations/receipts, mutate files or
  activate workers. Reading the shipped artifact and writing stdout/stderr are
  the only required I/O; no runtime state or user configuration is needed.
- In schema mode reject additional runtime operands/options (including `--profile`,
  `--node`, stdin/confirmation flags and output-file paths), streaming/watch flags,
  duplicate schema selectors, unsupported values and unknown commands before
  effects. Do not silently ignore execution options or fall through to execution
  when a schema is missing. `--schema-digest` is not `--schema`. Recognize the
  option only at registered resource-command boundaries: preserve tokens after
  `--` and the unprefixed `maia agent` passthrough/extension grammar; those are not
  schema-inspection routes and must not be intercepted by a global token scan.
- On success stdout is exactly one complete JSON Schema document plus a newline,
  with exit 0: no runtime data, text banner, ordinary result envelope or receipt.
  The document declares its supported dialect with `$schema`, has a versioned
  `$id`, and bundles references for offline resolution. On failure stdout is empty,
  exit is nonzero, and stderr contains a bounded local usage/schema error without
  reflecting secrets or complete supplied inputs. Never return a partial schema
  or fetch missing references. Freeze finite generation/output bounds in the
  implementation fixtures before enabling the mode.
- `input` describes normalized public operation parameters, not CLI flag syntax,
  credentials or the transport envelope; `--help` explains CLI argument mapping.
  `output` describes the registered command/version's full ordinary non-streaming
  JSON success and failure responses, including their actual CLI envelope, not
  just inner `data`. Schema inspection's raw document/error output is a separate
  local mode, not another business-operation result. Do not change existing
  command output formats merely to make schema export appear consistent.
- Generate or mechanically check the documents against the owning Effect schemas
  and exact registry/descriptor versions. Preserve representable constraints and
  document runtime-only refinements in schema descriptions; do not weaken Node
  validation or present JSON Schema as a complete authorization/semantic checker.
  Unsupported conversion must fail explicitly rather than silently widening the
  structural schema. Identical installed artifacts produce deterministic schema
  bytes; no request IDs, current time, user paths, credentials or live examples.
- SDK schema access and eligible model/voice tool descriptions reuse the same
  generated parameter/result definitions; surface envelopes remain explicitly
  distinct while operation-owned data is identical. Do not shell out to the CLI,
  add hand-maintained validators or create a universal model operation dispatcher.
  Live tool manifests remain filtered to the exact admitted Session/activation;
  static public schema availability grants neither tool exposure nor invocation.
- Local inspection needs no server handshake; it makes no claim about another
  Node's version, live capability, caller grants or release qualification. A
  registered release-disabled command may expose its public schema without being
  enabled. Missing/unregistered schemas fail explicitly. Current names and R1b
  compatibility remain intact: hypothetical plural resource commands do not
  become registered aliases just because examples use them.

For example, the planned option can inspect the existing `session show` command
path without a Session ID (`maia session show --schema`), or the normalized input
for creation (`maia session create --schema=input`). Future registered commands
such as `maia workers list --schema` and `maia workspaces list --schema` follow the
same rule only when their own registry/CLI slices exist. None of these schema
invocations is claimed as callable today.

## Generation and conformance

The registry generates or mechanically checks:

| Artifact                                                         | Source                                                                           |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Effect request/result/error types                                | operation descriptors and referenced schemas                                     |
| CLI grammar metadata                                             | operation descriptors plus CLI presentation file                                 |
| `maia help --json`                                               | registry plus implementation capability manifest                                 |
| SDK methods                                                      | operation descriptors                                                            |
| Per-command `--schema` documents and SDK/tool schema projections | owning Effect schemas, exact operation descriptors and surface envelope metadata |
| model action schemas                                             | eligible descriptors plus Agent policy                                           |
| voice action schemas                                             | eligible descriptors plus Voice policy                                           |
| event and receipt catalogues                                     | descriptor event/receipt metadata                                                |
| OpenAPI                                                          | descriptors explicitly exposed over HTTP                                         |

The following target commands are maintainer generation/conformance workflows,
not prerequisites for ordinary resource commands or schema-only inspection:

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
