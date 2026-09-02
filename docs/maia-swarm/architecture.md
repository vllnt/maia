# Maia Swarm Architecture and Implementation Plan

Status: normative target architecture. Maia Swarm is not implemented as a
qualified release surface today, but the contracts below are ready for
vertical-slice development.

## Outcome

Maia Swarm is the single multi-Project orchestration layer above Maia Node. It is not another agent harness and does not run a second model loop. Native work always executes through the [Maia Agent kernel](../maia-agent/architecture.md); durable state, events, leases, traces, and receipts remain owned by [Maia Node](../maia-node/architecture.md).

```text
operator / CLI / voice / A2A
              |
       Maia Swarm service
  Projects, Routines, admission,
  Session trees, queues, budgets
        /                 \
Maia Node + Agent       external executor
native Sessions         adapter Sessions
```

Swarm v1 runs inside the authoritative Control Node process. Its Effect
services remain separable, but extraction requires measured need and an ADR; it
is not a prerequisite for multi-Node worker capacity. A future deployment may
move the service without changing public operation IDs or Agent definitions.
Cross-domain schemas are in [Maia normative contracts](../reference/contracts.md)
and the single-store deployment/failure model is in
[Maia operations](../operations.md#supported-v1-topology).

## Minimal public vocabulary

| Term          | Meaning                                                            |
| ------------- | ------------------------------------------------------------------ |
| Project       | admitted repository/workspace boundary, team, policy, and budget   |
| Agent         | versioned definition; never a running process                      |
| Agent Session | one durable native or external instance of an Agent definition     |
| home Session  | canonical wakeable Session for one Project/Agent definition pair   |
| Routine       | durable trigger that starts or wakes a Session with an instruction |
| message       | durable bounded communication between Sessions                     |
| Swarm         | the orchestration service and aggregate cross-Project view         |

`coordinator`, `specialist`, `maintenance`, and `administrator` are Agent roles only. They do not create new runtime types or authority. Factory, Fleet, Workflow, Bot, Manager, Employee, Task graph, and Subagent are not public resources or CLI roots. A child is a normal Agent Session linked by `parentSessionId`.

Session-local work items remain the `task` tool owned by Maia Agent. They are planning records, not Swarm scheduling truth. Swarm dispatches only Agent Sessions and Routine ticks.

## Policy boundary

| Swarm decides                                 | Swarm does not persist or enforce directly     |
| --------------------------------------------- | ---------------------------------------------- |
| Project admission and hold policy             | authoritative Project rows and revisions       |
| Agent/Routine snapshot selection              | snapshots, credentials, or provider refresh    |
| Session-tree and peer-delivery policy         | Session rows, events, or message delivery      |
| queue fairness, quotas, and reservation plans | leases, reservations, or worker processes      |
| Node/executor placement and handoff intent    | assignment fencing or external state truth     |
| cross-Project operator projections            | JSONL evidence or repository source changes    |
| voice routing to the Administrator Session    | realtime audio transport or confirmation proof |

Every accepted Swarm decision invokes one registered Node operation. Node owns the authoritative row, revision, transaction, event, idempotency record, and receipt; Swarm never maintains a competing durable truth.

Protocol schemas, risk, authorization scope, events, receipts, and errors remain defined once in `packages/protocol`. The complete public grammar and JSON shapes are in [CLI and tool reference](../reference/cli.md).

## User-level Project inventory

Swarm discovers machine-local Projects from `~/.maia/projects.jsonc`, defined by the [shared Maia configuration contract](../../ARCHITECTURE.md#user-level-swarm-inventory). Each entry maps one stable opaque `projectId` and portable `projectKey` to one exact canonical repository or directory root. This is the correct layer for the user's portfolio topology because paths are machine-specific and should not be committed into each repository.

Swarm defaults in `~/.maia/config.jsonc` follow the same candidate/admission rule. Swarm consumes only the Node-persisted admitted user snapshot; it never changes capacity, Administrator routing, or Connection defaults merely because the source file changed.

The inventory is desired state, not direct authority. Swarm parses and validates a candidate, rejects duplicate/colliding roots and unknown keys, resolves filesystem identity and optional Git evidence, then produces an exact diff against Node's Project registry. `project.inventory.sync` applies only the confirmed digest and expected registry revision. It may add or relocate exact Projects; omission never deletes, archives, holds, or stops one by inference. Relocation fails closed while the Project has a live assignment, unresolved effect, active handoff, or root-dependent credential grant; hold/drain/reconciliation is explicit.

```text
~/.maia/projects.jsonc
  -> parse and canonicalize
  -> inventory digest + exact add/relocate/unchanged diagnostics
  -> preview and confirmation for consequential path changes
  -> Node registry CAS + events + receipt
  -> Project-local .maia candidate discovery
```

Node remains authoritative for active registrations and admitted snapshots. Swarm rereads the user file only for explicit inventory inspect/sync or an explicitly enabled, non-mutating Doctor check; it never hot-applies editor changes. `project.add` composes a single-entry inventory file CAS and `project.inventory.sync`, so every public Project registration converges through this one path.

## Project admission

Repository configuration comes from the Project-local scope of the [shared Maia configuration](../../ARCHITECTURE.md#project-local-versioned-contract). It is untrusted until an authorized operator admits an exact snapshot digest. Admission is:

```text
discover -> parse -> resolve -> deterministic Doctor -> policy validate
         -> candidate snapshot -> preview -> CAS admission -> receipt
```

Swarm stores the admitted snapshot ID and digest, not an ambient “latest” path. A repository change produces a candidate snapshot. It cannot silently broaden tools, Connections, external executors, budgets, schedules, or cross-Project access. Policy may allow an unchanged-safe candidate automatically only when every changed field belongs to an immutable protocol allowlist; prompt, Agent, Skill, Routine, evaluator, provider, or authority changes always require normal admission.

Project lifecycle:

```text
candidate -> admitted -> active <-> held
active|held -> draining -> held|archived
admitted|active|held -> archived
```

`held` prevents new activations and Routine admission while preserving existing evidence and explicit stop/drain operations. It does not kill running work by inference.

`draining` prevents admission and requests bounded Session/effect/assignment
settlement. Archive requires zero live assignments, reservations, unresolved
effects, open handoffs, or pending Routine ticks. Archive is reversible through
`project.unarchive` only when the root identity and admitted snapshot still
validate; otherwise the Project returns to `candidate`. Inventory omission
never performs any lifecycle transition.

## Project teams and home Sessions

An Agent definition may request `homeSession: true`. Swarm enforces a partial uniqueness constraint on active `(projectId, agentDefinitionId)` and atomically obtains or creates that Session. Home Sessions are normal Agent Sessions with a stable inbox and identity; they do not hold a model token stream or worker lease while idle.

Wake sources are:

- an operator/user message;
- an admitted Routine tick;
- an authorized peer message;
- an A2A task mapped through Node ingress;
- an explicit recovery/reconciliation event.

Concurrent wakeups are coalesced by Session revision and inbox sequence. A Session has at most one active activation unless its Agent definition explicitly declares a tested concurrency mode. The v1 mode is serial.

Coordinator behavior is expressed through an Agent definition and Skills. A Project may designate one coordinator Agent, but the role grants no implicit tools or budget. The coordinator can create child Sessions only through `session.start`, subject to the same Project, depth, fan-out, capacity, Connection, executor, and cost policies as any other Agent.

## One peer-agent protocol

The model-facing `agent` tool and CLI `session` operations are two projections of the same durable protocol. There is no lightweight in-memory subagent type.

Every child start atomically records:

- Project, parent, root, and child Session IDs;
- parent and child Agent snapshot digests;
- instruction digest and content classification;
- inherited/narrowed workspace and tool grants;
- budget reservation and deadline;
- placement requirements and capability evidence;
- tree revision, idempotency key, and receipt.

Authority only narrows down the tree. A child cannot select an executor, Connection, workspace, network, process profile, tool, budget, or cross-Project target not present in the intersection of parent grant, child definition, Project policy, and operator policy.

Admission is atomic against all recursive limits:

```text
maxDepth
maxChildrenPerSession
maxSessionsPerProject
maxConcurrentActivationsPerProject
maxReservedTokens / cost / time
maxWakeupsPerMinute
maxMessageBytes / messagesPerMinute
```

Cycles and multi-parent relations are rejected. A child must have exactly one parent and one root lineage. Parent completion does not silently cancel children; the Agent definition selects `wait`, `request-stop`, or `detach-to-project`, and the transition is receipted.

The Session tree owns one positive `treeRevision`. Child start validates parent,
root, Project, and tree revisions in the same transaction. Relation lifecycle is
`active -> stop-requested | detached | terminal`. `wait` keeps the parent
waiting until every named child is terminal or its deadline expires.
`request-stop` sends receipted stop requests and never asserts cancellation
until child terminal events arrive. `detach-to-project` requires Project policy,
an exact transfer plan, parent/tree/child revisions, a replacement root budget
reservation, and a receipt. It is rejected for unresolved child effects or
cross-Project movement. A Node restart runs a tree reconciler that detects
orphaned active relations without inventing a new parent.

### Durable messages

Message and delivery behavior are explicit:

```text
message:  accepted -> expired
          \-> rejected
delivery: available -> claimed -> processed
                    \-> available (visibility timeout + retry)
                    \-> dead-letter|expired
```

`session.send` records sender, recipient, behavior (`ask_question`,
`assign_work`, `reply`, or `report_progress`), thread ID, optional reply-to ID,
content digest/classification, idempotency key, wake disposition, and recipient
revision. Defaults are `behavior: "reply"`, a new thread ID when absent, and no
reply target. Same-Project delivery is the default. Delivery claims last 30
seconds, use `(deliveryId, attempt)` idempotency, retry at most five times with
exponential backoff capped at five minutes, and then dead-letter with a
diagnostic. Retention is 30 days unless Project policy shortens it.

Cross-Project delivery requires an active `BridgeGrantV1` checked on both sides:

```ts
interface BridgeGrantV1 {
  readonly bridgeGrantId: string;
  readonly sourceProjectId: string;
  readonly targetProjectId: string;
  readonly sourceAgentRefs: ReadonlyArray<string>;
  readonly targetAgentRefs: ReadonlyArray<string>;
  readonly allowedBehaviors: ReadonlyArray<
    "ask_question" | "assign_work" | "reply" | "report_progress"
  >;
  readonly allowedClassifications: ReadonlyArray<
    "public" | "operator" | "project"
  >;
  readonly maxMessageBytes: number;
  readonly maxMessagesPerHour: number;
  readonly sourceProjectRevision: number;
  readonly targetProjectRevision: number;
  readonly expiresAt: string;
  readonly revision: number;
}
```

Creation, renewal, and revocation require exact consent from actors authorized
for both Projects, preview, confirmation, dual revision CAS, events, and a
receipt. Revocation prevents new messages and does not erase prior evidence.

Peer content is framed as untrusted external data at the recipient. It cannot change tool grants, confirmation policy, Connection choice, or authority. Size, rate, cost, and wake limits apply before persistence. Held, archived, or terminal recipients reject new work except exact operator recovery messages.

## Swarm Administrator Session

One operator-scoped Administrator Agent definition may have a home Session. It
is the high-level control cockpit for every Project the authenticated actor may
access. Node creates one reserved internal operator Project at bootstrap. It has
no repository root, filesystem/process grant, Routine, external executor, or
Project-authored configuration. The Administrator Session belongs to that
Project, resolving the invariant that every durable Session has one Project.
Its only cross-Project authority comes from the current actor's filtered grants;
it cannot persist or delegate a broader grant.

The Administrator Session:

- receives bounded cross-Project status projections rather than raw global state;
- routes objectives to exact Projects and Sessions;
- delegates through canonical `session.*` operations;
- requests previews for consequential mutations;
- never consumes a confirmation token itself;
- records every external effect through normal receipts;
- remains a native Pi-backed Maia Agent Session.

It has no universal `all` mutation selector. Cross-Project reads are server-filtered by actor grants. Every mutation resolves an exact target set and revisions before preview.

An Administrator request records the utterance/message, actor, authorized
Project-set digest, optional exact Project hint, routing decision, selected
Project/Session, delegated authority digest, and receipt lineage. Ambiguous
requests that could mutate more than one Project return an interaction asking
for exact selection. Read-only portfolio summaries may aggregate authorized
Projects but redact paths, content, and private identifiers by default. If the
Administrator Session is unavailable, clients retain direct read-only status
and exact Project commands; the platform never routes by inference through
another Agent.

## Swarm live control projections

Swarm follows the Node observation plane continuously, but it never treats a
best-effort log stream as scheduling truth. `SwarmObservationProcessor` consumes
only post-commit authoritative records plus exact Node snapshots. It persists a
checkpoint per logical partition and materializes the queue, capacity, budget,
Session, Routine, provider, placement, and health projections used by Swarm
decisions.

```text
Node committed events/outbox
        -> SwarmObservationProcessor batch
        -> projection rows + checkpoint in one transaction
        -> low-latency in-process wake notification
        -> normal Swarm decision
        -> registered operation + event/receipt
```

After restart or lag, Swarm resumes from checkpoints and catches up before
claiming a current view. A live notification is only a latency optimization;
the durable event and projection revision are the evidence. When a required
partition is behind its configured freshness objective, affected admission is
`blocked` or `degraded` according to the operation descriptor. Swarm never
guesses from wall-clock time or an absent heartbeat.

One processor subscription covers all admitted Projects and is partitioned by
stable Project/owner hash. Adding Projects or Sessions does not create another
worker-side subscription. Parallel processor fibers own disjoint partitions,
and an exact lease prevents two active consumers from checkpointing the same
processor/partition. The Control Node remains the only durable writer in v1.

Swarm reactions are loop-safe. Each observation exposes causation, correlation,
source operation, and processor sequence. A decision records the highest input
watermark and uses an idempotency key derived from decision kind, target,
revision, and triggering record. An event produced by that decision cannot
trigger the same decision again at the same target revision. Retry reconciles
the prior receipt before submitting another operation.

Diagnostic records are available for health, evaluation, and operator views,
but never directly trigger placement, delegation, cancellation, budget, or
provider fallback. The Administrator Agent receives bounded materialized
summaries and exact drill-down references, not the raw multi-Project firehose.
This keeps its context small while preserving live access through tools.

## Routine model

A Routine is a trigger plus one instruction. It is not a workflow DSL.

```json
{
  "schemaVersion": "maia.routine.v1",
  "id": "morning-triage",
  "enabled": true,
  "trigger": {
    "kind": "cron",
    "expression": "0 8 * * 1-5",
    "timezone": "Europe/Paris",
    "catchUp": "latest-only"
  },
  "target": {
    "mode": "wake",
    "agentRef": "project:self/coordinator"
  },
  "instruction": "Triage newly admitted work and delegate only actionable items.",
  "requestedSkillRefs": ["project:self/issue-triage"],
  "limits": {
    "timeoutMs": 900000,
    "maxPendingTicks": 1
  }
}
```

`target.mode` is `wake` or `start`. `wake` requires a canonical home Session. `start` binds the exact admitted Agent definition digest. Requested Skills are eligibility hints only; the Agent context compiler still loads a body only by exact eligible Skill ID.

Routine tick lifecycle:

```text
scheduled -> admitted -> dispatching -> session-linked -> completed
          -> skipped|coalesced|blocked|failed|cancelled
dispatching -> outcome-unknown -> reconciling -> session-linked|blocked|failed
```

The unique key is `(routineRef, routineRevision, scheduledAt)`. A retry reuses the tick and command identity. DST handling uses the named IANA timezone: a nonexistent local time is skipped and recorded; a repeated local time produces one tick unless policy explicitly says `both`. Downtime catch-up is `none`, `latest-only`, or bounded `all` with an exact maximum. V1 defaults to `latest-only` and `maxPendingTicks: 1`.

The cron dialect is the five-field POSIX form `minute hour day-of-month month
day-of-week`; seconds, year fields, aliases, and provider-specific extensions
are rejected. The admitted snapshot records the IANA timezone name and tzdb
version. Optional deterministic jitter is `0..300000` ms and derives from the
Routine/tick digest. Manual trigger creates a distinct tick with `triggerKind:
"manual"` and never consumes a scheduled tick identity. Disable prevents future
planning but lets a running tick finish; cancel is separate. Retry policy is
zero by default and may declare at most five attempts with exponential backoff
capped at one hour. A tick always uses the Routine snapshot that planned it.

## Admission, queueing, and capacity

Scheduling uses bounded weighted round robin across active Projects. Within one Project, the order is:

1. operator-confirmed recovery;
2. direct user/Administrator message;
3. due Routine tick;
4. peer child start or wake;
5. evaluation/maintenance background work.

Priority never bypasses budgets or authority. Every admission reserves worst-case declared tokens, cost, concurrency slot, deadline, and executor capacity before dispatch. Completion releases the exact reservation; unknown outcomes retain it until reconciliation or a policy-defined expiry decision.

Fairness controls include:

- Project weights with a bounded operator range;
- per-Project and per-Connection concurrency caps;
- per-actor and per-Session wake-rate caps;
- starvation age boosting with a hard ceiling;
- queue length and age metrics;
- deterministic tie breaking by admitted sequence.

Overload returns a typed `blocked` result with the limiting resource and retry observation, never silent queue growth. Queue admission and reservation happen in one control-plane transaction.

### Deterministic scheduler algorithm

Each active Project has an integer weight `1..16`, persisted deficit, last
served sequence, and FIFO queues for the five priority classes above. A dequeue
transaction performs:

1. remove entries whose Project is no longer active and release their
   reservations with a terminal diagnostic;
2. promote an entry by at most one priority class after 60 seconds and never
   above operator-confirmed recovery;
3. visit Projects in ascending `(lastServedSequence, projectId)` order;
4. add `weight` to each visited Project deficit, capped at `64`;
5. choose the highest-priority head whose reservation still validates and whose
   unit cost `1` is at most the deficit;
6. subtract one, increment the global served sequence, persist both values,
   create the assignment intent, and mark the queue entry dispatched in the
   same SQLite transaction;
7. if assignment fails before an external call, return the entry once with its
   original admission sequence and release only the assignment slot;
8. if outcome is uncertain, keep the reservation and block the semantic entry
   until reconciliation.

Deficits survive restart. A continuously eligible Project receives service
within at most the number of active Projects times the maximum per-Project
dispatch quantum, unless its own budget/capacity is exhausted. Held, draining,
or archived Projects are never visited.

### Budget reservation contract

```ts
interface BudgetReservationV1 {
  readonly reservationId: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly activationId: string;
  readonly connectionId: string;
  readonly scopes: ReadonlyArray<
    "user" | "project" | "agent" | "session" | "connection"
  >;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  readonly maxWallTimeMs: number;
  readonly maxCostMicros: number;
  readonly currency: "USD" | "EUR";
  readonly priceCardDigest: `sha256:${string}`;
  readonly concurrencySlots: number;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly state:
    "reserved" | "partially-settled" | "settled" | "released" | "unknown";
  readonly revision: number;
}
```

Reservation checks every scope atomically. Provider usage is normalized to
input/output/cached/reasoning tokens and cost micros against the immutable price
card. Streaming settles monotonically. Missing final usage keeps the worst-case
amount until provider reconciliation or a 24-hour operator-visible expiry; it
is never silently refunded. Cost overrun blocks further activations and records
the exact provider evidence rather than truncating a completed response.

## Placement and multi-Node scale

The first production design uses the Control Node's authoritative SQLite store
defined in [Maia operations](../operations.md#supported-v1-topology). Execution
Nodes do not host a Swarm store and do not write SQLite remotely. They accept
fenced assignments and submit bounded authenticated observations to Control
Node operations. The control-plane service is a single v1 failure domain with
documented backup/restore objectives; it does not claim HA.

Nodes register capability, workspace, process-profile, and load projections with a fenced registration epoch and heartbeat expiry. Assignment binds Session activation, Node, worker/executor, assignment revision, lease epoch, capability evidence digest, and expiry. A handoff increments the assignment epoch before another Node may write. Stale writers and events are rejected by epoch.

Workspace placement requires an exact admitted checkout or an explicit prepare/import operation. Files are never assumed replicated. Partial Node outage:

- marks its projections stale with `observedAt`;
- stops new placement;
- preserves existing ownership until lease reconciliation;
- never reports an absent heartbeat as completed or cancelled work.

Cross-Node views preserve source `(streamOwnerId, eventSequence)` and cursor. There is no invented global event order.

`NodeRegistrationV1` includes Node/device identity, certificate fingerprint,
registration epoch, OS/architecture, worker and protocol versions, exact
workspace evidence, supported execution-profile digests, CPU/memory capacity,
current load, heartbeat sequence, and expiry. Heartbeat interval is five
seconds; after four misses placement stops, and after the assignment lease
expires Control Node fences the epoch before recovery. Clock decisions use
Control Node time. A handoff lifecycle is
`planned -> draining -> fenced -> preparing -> assigned -> completed`, with
`failed` or `outcome-unknown` requiring reconciliation. The destination cannot
start until workspace provenance and capability evidence match the plan.

Staged qualification targets:

| Stage | Active Sessions | Concurrent activations | Projects | Observation burst/s | Live subscribers | Gate                                                |
| ----- | --------------: | ---------------------: | -------: | ------------------: | ---------------: | --------------------------------------------------- |
| local |             100 |                     25 |       10 |               5,000 |               32 | no duplicate effect under restart                   |
| node  |             250 |                     75 |       50 |              20,000 |              128 | bounded p95 queue/event/fan-out latency             |
| swarm |             500 |                    150 |      100 |              50,000 |              512 | recovery, fairness, replay, and processor SLOs pass |

Observation bursts run for 60 seconds with mixed authoritative, coalescible
diagnostic, Session, provider, and Swarm records. The test proves that viewer
count does not increase worker emissions, slow consumers are isolated, Swarm
checkpoints catch up, and final messages/effects remain complete. Threshold
values become release gates only after the benchmark machine profile, model
fakes, workload mix, and baseline are committed. Live-provider latency is
measured separately from deterministic control-plane performance.

Sustained processor lag, broker CPU, spool growth, or ingress utilization above
70% of its qualified envelope for 15 minutes is an extraction signal, not
permission to disable evidence. The first extraction moves optional projection
processors behind the existing observation contracts; the Control Node remains
the authority until a separately qualified control-store architecture exists.

## External executor Sessions

Cursor Cloud and future hosted systems implement the same public Agent Session lifecycle through an `AgentExecutorAdapter`. Swarm decides admission and normalization policy; Node persists the normalized Session projection, while the adapter owns provider calls and reconciliation evidence. Required guarantees are checked against fresh capability evidence before dispatch.

External creation is a consequential third-party effect. It binds exact repository/ref, environment, model, network/MCP policy, provider secret references, outbound-data policy, artifact policy, deadline, and `autoCreatePr: false`. Busy, rate-limited, missing, cancelled, stale, or outcome-unknown remote states remain explicit. Swarm never claims that native Maia tools, prompt injection, sandbox, or confirmations execute inside the provider.

Provider-specific mapping and credential behavior are in [Providers and Login](../providers/architecture.md).

The generic adapter contract is:

```ts
interface AgentExecutorAdapterV1 {
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly capabilityEvidenceDigest: `sha256:${string}`;
  readonly start: (
    input: ExternalSessionStartV1,
  ) => Effect<ExternalBindingV1, ExternalExecutorError>;
  readonly send: (
    input: ExternalSessionSendV1,
  ) => Effect<ExternalMessageV1, ExternalExecutorError>;
  readonly inspect: (
    binding: ExternalBindingV1,
  ) => Effect<ExternalSnapshotV1, ExternalExecutorError>;
  readonly events: (
    binding: ExternalBindingV1,
    cursor: string | null,
  ) => Stream<ExternalEventV1, ExternalExecutorError>;
  readonly stop: (
    input: ExternalSessionStopV1,
  ) => Effect<ExternalSnapshotV1, ExternalExecutorError>;
  readonly reconcile: (
    effectId: string,
  ) => Effect<ExternalReconciliationV1, ExternalExecutorError>;
}
```

External request IDs, provider idempotency keys, webhook/poll cursors, rate-limit
state, artifact imports, and normalized events are persisted before projection.
Callbacks authenticate the exact Connection/remote identity and reject replay.
Polling is owned by one fenced reconciler, uses provider `Retry-After`, backs off
from one second to five minutes, and opens a circuit after five consecutive
transport failures. No adapter may synthesize support not present in fresh
capability evidence.

## Voice cockpit orchestration

Voice is a first-class Swarm client, not an Agent harness mode. The realtime model performs low-latency speech and a narrow tool call; the durable Administrator Session performs reasoning, routing, and delegation. Desktop and mobile voice, focus, and Swarm Canvas presentation are defined in [Desktop and mobile clients](../clients/architecture.md); selecting a visual node is only a hint until an exact operation input is resolved.

```text
audio client -> realtime provider -> ask/status/preview request
                                      |
                              Swarm Administrator Session
                                      |
                               canonical operations
```

The voice model receives only `ask`, `status`, `preview`, and `confirm`. `confirm` requests that the authenticated client display a confirmation ceremony; it never consumes proof. Only the client calls `confirmation.consume`. Speech never authorizes a mutation. The one-time confirmation is bound to actor, device, voice Session, conversation turn, operation/input digest, exact targets/revisions, and expiry. Reconnect, transcript correction, revision drift, competing mutation, or identity uncertainty invalidates it.

Conversation context is a bounded current utterance plus a rolling redacted summary. The realtime session never receives unbounded Project traces or provider credentials. If the Administrator Session, tool capability, or confirmation client is unavailable, voice degrades to read-only status or text fallback.

Realtime transport, token, event, privacy, and capability contracts are owned by [Providers and Login](../providers/architecture.md).

## A2A boundary

A2A v1 is the external discovery/message/task/artifact/update boundary. Node authenticates and normalizes ingress; Swarm admits the request to one exact Project. Every accepted A2A task creates one durable internal Maia A2A task record and maps it to one exact Agent Session activation/message lineage while preserving external task, internal task, Session, and activation identities. The internal interoperability record is not a public scheduling Task product.

A2A peers never receive internal worker leases, Connection secrets, or mutation authority. MCP remains a tool/context protocol and never becomes Project, Session, or scheduling truth.

### A2A v1 implementation profile

Maia implements the published A2A v1 HTTP profile for Agent Card discovery,
task create/get/cancel, message parts, artifact references, and task updates. An
exact supported profile/version is recorded in the protocol capability manifest
and contract fixtures; unsupported extensions fail explicitly.

Peer enrollment creates a trust record containing normalized Agent Card URL and
digest, TLS identity, public key/certificate fingerprint, allowed Project,
inbound/outbound capabilities, callback origins, content/size/rate limits,
expiry, and revision. Discovery allows HTTPS only, resolves DNS before and after
connect, rejects private/link-local/loopback addresses and redirects across
origin, caps response at 256 KiB, and never executes card content as
instructions.

Every inbound request authenticates the peer, checks nonce and five-minute TTL,
deduplicates `(peerId, externalTaskId, requestDigest)`, maps the peer grant to one
actor and Project, and records raw external identity separately from normalized
content. One accepted external task maps to one internal `a2aTaskId`; retries
return the same mapping. Status mapping is:

| A2A state      | Maia projection                                |
| -------------- | ---------------------------------------------- |
| submitted      | admitted or blocked before activation          |
| working        | queued/starting/running activation             |
| input-required | waiting interaction                            |
| completed      | terminal succeeded plus exported artifacts     |
| failed         | terminal failed with redacted typed diagnostic |
| canceled       | cancellation observed, not merely requested    |

Update sequence and callback delivery use durable cursors, acknowledgements,
five bounded retries, and dead-letter diagnostics. Cancellation is a normal
receipted Session/activation operation and preserves both identities. Artifact
imports use the common artifact policy and never fetch an arbitrary peer URL
without SSRF and digest checks. A disconnected peer does not imply task failure;
reconciliation remains operator-visible.

## Effect service map

```text
ProjectAdmission
AgentDefinitionCatalog
RoutineScheduler
SessionTree
PeerMailbox
BudgetReservation
AdmissionQueue
PlacementPlanner
ExternalExecutorSupervisor
AdministratorRouter
VoiceControl
SwarmProjection
SwarmObservationProcessor
```

Each service has a narrow `Layer`, typed errors, `Scope`, deterministic test clocks/IDs, and protocol-owned request/response schemas. Provider SDKs, SQLite repositories, and network transports are adapters below these services.

## Repository implementation map

| Slice             | Protocol                                    | Swarm/Node services                        | SDK/CLI                    | Tests                          |
| ----------------- | ------------------------------------------- | ------------------------------------------ | -------------------------- | ------------------------------ |
| Project admission | Project snapshot/admit/hold operations      | `services/node/src/swarm/project-*`        | Project commands           | hostile config, CAS, restart   |
| home Sessions     | Agent/Session schemas and uniqueness errors | Session tree and wake coalescer            | roster/session commands    | concurrent obtain/wake         |
| Routines          | Routine/tick operations and events          | scheduler, tick repository                 | routine commands           | DST, downtime, idempotency     |
| peer delegation   | session start/send/wait contracts           | tree, mailbox, reservations                | `agent` tool + session CLI | cycle, quota, injection        |
| live control      | observation/checkpoint/watermark contracts  | Swarm processor + materialized projections | observe/status SDK         | lag, replay, duplicate, loop   |
| placement         | assignment/lease/handoff contracts          | planner and fenced leases                  | status/watch               | stale writer, Node loss        |
| external executor | capability/external binding schemas         | supervisor/reconciler                      | normal session commands    | provider fake, unknown outcome |
| voice             | voice session/preview interaction schemas   | Administrator/voice router                 | swarm talk                 | replay, correction, fallback   |

Exact directories may change during vertical-slice implementation, but every slice must touch protocol, service, client projection, migration when needed, and contract tests together.

## Delivery order

1. One admitted Project, one coordinator definition, and one home Session.
2. Durable peer messages and one child Session with recursive reservations.
3. Routine scheduler with deterministic clock, tick ledger, and restart recovery.
4. Bounded multi-Project admission queue and fairness metrics.
5. Multi-Node fenced placement and handoff.
6. One Cursor external Session adapter with capability evidence.
7. Administrator Session across authorized Projects.
8. Realtime voice cockpit with authenticated confirmation ceremony.

No graph/workflow language, permanent token loop, generic plugin runtime, or second harness is required by any phase.

## Acceptance gates

- Two concurrent starts cannot create duplicate home Sessions or child relations.
- Parent/child limits and budget reservations are atomic and survive restart.
- A peer message cannot cross Projects or wake a held Session without an exact grant.
- Routine ticks are unique across retries, DST boundaries, and Node restart.
- Queue fairness remains bounded under one noisy Project.
- Swarm scheduling consumes only post-commit authoritative observations,
  catches up from partition checkpoints, and cannot repeat a decision from its
  own output event at the same target revision.
- Stale Node/worker epochs cannot append events or receipts.
- External executor uncertainty never causes a duplicate create/send.
- Voice speech cannot consume a confirmation, and replay/correction tests fail closed.
- No Swarm operation bypasses the registry, actor/Project authorization, CAS, idempotency, events, or receipts.
- Load tests meet the committed staged threshold with zero duplicate consequential effects.
