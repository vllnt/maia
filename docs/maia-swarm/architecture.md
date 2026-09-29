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

## Coordinator ownership and visibility

**Target contract, not implemented isolation.** Maia, each Workspace coordinator
and each Project coordinator are distinct principals and durable owners. They
reuse the Maia Agent kernel, not a shared model Session, memory, credentials or
mutable context. One trusted Control Node enforces all owners; this is not a
proposal for independent databases, services or competing runtime authorities.

| Owner         | Owns and may discover                                                                                                         | Excluded from its discovery surface                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Maia / global | Its global conversation, preferences, requests and delegation records; authorized Workspace directory and permitted summaries | Other owners' scopes; an unrestricted Project/worker directory or private child context                |
| Workspace     | Its conversation, shared knowledge, objectives and delegation records; its own Project directory and permitted summaries      | Other Workspaces, their names, Projects or activity                                                    |
| Project       | Its conversation, knowledge, work, artifacts and authorized Sessions/workers                                                  | Other Projects, including siblings in the same Workspace                                               |
| Worker        | Its assignment, resources and explicitly supplied or granted Project context                                                  | Sibling workers and wider Project records unless the assignment grants those reads; all other Projects |

Organization membership is not content permission. Discovery of a child permits
only the admitted summary, not its private history, tools or credentials. A
coordinator never inherits the human client's broader portfolio grants. Every
activation binds an exact owner kind/identity, principal, Session and policy
revision; role labels alone grant nothing. Project-owned Session schemas remain
valid for Projects. Global/Workspace ownership needs an explicit compatible
protocol/storage extension before activation; do not fake it with a caller
Project ID, a synthetic all-powerful operator Project or an implicit wildcard.
Existing IDs/history must be preserved by migration or activation must be refused.

Workspace ownership is not limited to its coordinator. R3 must support multiple
ordinary Workspace-owned Sessions with distinct histories, even in an empty
Workspace with no Project, repository or Execution Environment. Creating or
reopening one does not create/wake a coordinator; canonical-home uniqueness must
not collapse ordinary conversations. Their owner/Session grants, context and
lifecycle follow the [Session ownership contract](../reference/contracts.md#ordinary-workspace-session-ownership).
A Session cannot acquire coordinator authority from its role label or another
Session's shared Workspace owner. Project execution is separately delegated into
Project scope, never satisfied by silently reparenting the Workspace conversation.

The human client may navigate its authorized portfolio and directly address an
exact Session. That does not give the receiving Project lateral visibility or
retarget its tools. A Workspace ownership boundary always exists, but its model
need not wake for every delegation. Node can deliver an exact admitted request
through that boundary without a mandatory Workspace model hop. Idle coordinators
hold no model stream. Cross-Workspace work is mediated by Maia; cross-Project work
within one Workspace is mediated by that Workspace, never sibling discovery.

```mermaid
flowchart TD
    Maia["Maia: authorized Workspace directory"]
    Maia --> WA["Workspace A: own Project directory"]
    Maia --> WB["Workspace B: own Project directory"]
    WA --> PA1["Project A1: own work only"]
    WA --> PA2["Project A2: own work only"]
    WB --> PB1["Project B1: own work only"]
    PA1 --> Workers["Assignment-scoped workers"]
```

### Parent-mediated delegation

The parent owns the request/delegation record; the recipient owns its accepted
work and execution resources. Node links exact identities instead of granting
two owners control of one mutable task. Cross-owner delegation is not a
same-Project Session-tree child relation and must not reuse its inheritance
semantics to widen grants. Compose existing message, task and Session owners;
no new task-graph product, workflow language or scheduler is introduced.

Before any delivery the contract freezes sender/recipient owner and Session,
source-message references, objective, constraints, acceptance criteria, permitted
input/output classes, policy/revision fences, expiry, budgets, idempotency and
receipt lineage. Task-local references and reply capabilities must not reveal
hidden sibling IDs through correlation metadata. Node retains full provenance
under its audit policy and projects only what the recipient may see.

A Project returns a result or out-of-scope need to its bound parent. The parent
may independently delegate to another child and convey an explicitly permitted
input/result. It must not relay private text, titles, paths or citations merely
because both children belong to it; read access and model-written redaction are
not disclosure permission. Replies are data, not grants. Steering/cancellation
requires the exact rights recorded for that delegation and is not settled until
observed. Retries reconcile the original identities; late results after
revocation, expiry or recipient replacement cannot admit new work.

## Router-first execution and attention

**User-approved target, not implemented or qualified by this document.** This
section owns routing, parallelism, work/feedback policy and role boundaries.
[Node](../maia-node/architecture.md#session-context-graphs-and-linked-journal-views)
owns context/journal state and evaluation; [presentation](../clients/presentation-runtime.md#client-focus-graphs-and-input-binding)
owns client signals and delivery adapters; [operations](../operations.md#ai-dependency-outage-and-manual-recovery)
owns outage recovery. The roadmap sequences their vertical slices; do not create
another scheduler, graph database, queue service or domain-specific router catalog.

### Roles and readiness

Maia, Workspace and Project coordinators use **one scoped coordinator
implementation**, not separate orchestration engines. The routing, context
preparation, queues, journals, delegation and feedback contracts are identical;
owner scope, grants, admitted configuration, model/effort policy and budgets vary.
Maia sees its authorized Workspace directory and permitted summaries; a Workspace
sees its own Projects; a Project uses its own detailed context and workers. Each
keeps a distinct Session/history and context graph. No instance inherits another's
private context or broader human permissions. Exact authorized Project requests
can go directly there without paying for every ancestor model hop. Shared logic
does not remove parent-mediated cross-owner delegation or scope-specific admission.

- Coordinators and autonomous bots combine a reasoning LLM with the shared Jev
  evaluation capability. Bot is a role, not a new runtime or CLI resource.
- Execution workers use LLMs and their admitted ordinary tools. Their projection
  excludes direct Jev/evaluation access and routing-policy ownership. Central
  services prepare their scoped context and model/effort setup.
- Node validates and executes decisions; Jev supplies judgments, never grants,
  lifecycle truth or independent verification. A coordinator may request follow-up
  work through the same admission path, including return to an eligible existing
  Session; replies do not transfer ownership or authorize sibling discovery.
- Automated operation requires both its admitted reasoning-model capability and
  Jev. Missing, disabled or failed required dependencies block affected new AI
  decisions/dispatches with explicit unavailability. Cached scores, FIFO or a
  fallback LLM must not silently simulate an available AI mode. Manual Node/SDK/CLI
  operations, authoritative observations, safety controls and honest acknowledgements
  remain available. Already-admitted effects are tracked/reconciled, not killed or
  replayed solely because an evaluator failed; a later boundary needing new AI
  judgment waits. Manual admission with explicit supported configuration is distinct
  from automatic fallback and still needs a usable LLM for actual LLM work.

### Routing plans and bounded parallelism

The initial Jev router judges eligible intents, destinations and candidate setup
without requiring a reasoning-coordinator pass for every known request. A complex
or ambiguous decomposition may route to a coordinator or request clarification.
Jev does not freely generate transcript splits or new capabilities: code supplies
candidates, and the LLM may propose bounded plans with original input references.
Preserve the whole request and shared constraints such as "test both; do not deploy".
Multiple intents use independent judgments, not one exclusive Choice.

Dynamic plans are versioned data over existing registry operations, admitted
Session/activation/delegation primitives and explicit dependencies. They are not
executable router code, plugins, a workflow language or a second operation catalog.
Node validates exact targets, caller rights, input schemas, expiry, resource/spend
bounds and risk/confirmation rules before admission and again where required at
execution. Temporary request plans stay within existing grants; persistent/shared
policy changes require their owning preview/confirmation, revision and receipt
contract. Model suggestions cannot self-register tools or expand authority.

Run independent admitted branches concurrently across authorized scopes. Queued
branches retain their exact request/parent/recipient lineage; dependency joins wait
only for their named inputs. Journal sequencing orders observations, not worker
execution. Sequential gates remain authorization before export, approval before
consequential work, final context compilation before a model call, and observed
handoff/outcome before the corresponding acknowledgement. Independent evaluation
questions over the same authorized state may share one call; evidence-dependent
questions need another bounded round. Do not mix private owners' histories to
increase batching or claim unlimited routes, requests or parallel workers.

A coordinator can return results to routing for a follow-up, but Node bounds the
entire request's branch count, depth, time, candidates, retries and spend. Reconcile
existing work/unknown effects rather than duplicating dispatch. Session-local task
notes are not Swarm scheduling truth: branches reference existing durable operations,
Session activations and assignment/delegation records, not a new task-graph product.

### Work priority and separate message lanes

Human requests, coordinator task requests, worker events and user feedback are
separate logical lanes over the same public SDK, Node journal and scoped delivery
infrastructure. Node derives authenticated origin and authority; an internal task
or worker report must never become a human instruction or approval. Protect user
cancellation, lease/receipt handling and confirmations from background traffic.

One shared Jev scorer uses separate versioned work-priority and attention rubrics:
relevance to the request, semantic urgency, unblocking value and attention value.
Measured deadlines, costs, queue age and actual dependency state come from Node,
not model guesses. Keep raw typed scores/uncertainty and their source, model/rubric,
policy revision and expiry; do not compare incompatible rubric scales as one number.
Node applies deterministic eligibility, reserved control classes, fair shares,
aging and capacity limits before using advisory ranking within eligible classes.
No score bypasses a dependency/confirmation, starves a scope indefinitely, cancels
running work, hides a required failure or certifies completion. Re-score meaningful
changes in bounded batches, not every token or clock tick. Required AI scoring
failure follows the readiness gate above; it is not permission for autonomous FIFO.

### Journal-driven acknowledgements and feedback

Work admission/dispatch and feedback delivery use separate bounded logical queues.
The [linked journal views](../maia-node/architecture.md#session-context-graphs-and-linked-journal-views)
remain the record of truth; feedback is a projection, not another history store.
Record each accepted/queued branch and each confirmed handoff without waiting for
its results. The deterministic acknowledgement fast lane can immediately report
"two dispatched; one queued" from actual evidence. Received, queued, dispatched,
running, completed and dispatch-unconfirmed have distinct meanings; transport
receipt alone does not prove executor acceptance. Acknowledgement never substitutes
for human confirmation. Unknown handoffs retain their original identity for recovery.

The feedback router wakes on meaningful new events, a bounded deferred deadline,
or relevant context/presence/preference changes. Its authorized input includes the
original request, current originating view/Session, previous delivered/seen/explicitly
acknowledged feedback, pending age and user notification preferences. Idle is a
reported/expiring client signal, not proof that work stopped or a person read a
message. State/resource updates and mandatory visibility bypass model latency.

Jev recommends relevance, grouping, timing and an allowed channel. The coordinator
LLM writes an explanation only when useful; code composes approved visual updates
and voice adapters speak admitted content. Choices include an existing-view update,
attention card/badge, grouped summary, conversation reply, opt-in originating-device
speech, bounded deferral or no interruption. No interruption never means deleting
journal evidence, suppressing an explicitly owed answer or hiding required approvals,
failures and unknown outcomes. Mandatory visibility need not mean mandatory speech.

Deduplicate delivery, coalesce replaceable progress rather than required outcomes,
and revalidate queued content against scope, expiry and view generation. Deferral
has a finite timer and cannot rely on another event eventually arriving. Keep
channels independent so slow speech cannot block visual updates; never broadcast
speech or steal another client's focus. Preserve delivery, seen and acknowledgement
as separate observations. Under AI outage, semantic feedback stops; essential
status/acknowledgements and a truthful unavailable/manual-recovery path remain.

### End-to-end flow and extension boundaries

```mermaid
flowchart TD
    Clients["Desktop and mobile input with separate focus snapshots"] --> SDK["Public SDK"]
    SDK --> Gate["Node validates origin, scope and input binding"]
    Gate --> Input["Accepted input journal view"]
    Context["Authorized Session graph and ephemeral client context"] -.-> Router
    Input --> Router["Initial Jev routing and setup judgments"]
    Plans["Coordinator-proposed bounded plans"] --> ValidatePlan["Node registry and policy validation"]
    ValidatePlan -.-> Router
    Router --> Admit["Node approval, admission and priority policy"]
    Admit --> Queue["Bounded work queue"]
    Queue --> Dispatch["Dispatch independent eligible branches"]
    Dispatch --> Workers["Parallel LLM-only execution workers"]
    Dispatch --> Reads["Direct admitted operations"]
    Dispatch --> Coordinator["Coordinator LLM when needed"]
    Coordinator --> Plans
    Dispatch -->|"Confirmed handoffs"| Journal["Node journal and event queues"]
    Workers --> Journal
    Reads --> Journal
    Coordinator --> Journal
    Journal -->|"Authorized follow-up evidence"| Coordinator
    Journal --> Ack["Immediate factual acknowledgements and resource updates"]
    Journal --> Feedback["Feedback queue: event, time and context triggers"]
    Context -.-> Feedback
    Feedback --> Analyze["Jev attention judgments and LLM composition when needed"]
    Analyze --> Delivery["Node validates scoped feedback delivery"]
    Ack --> Delivery
    Delivery --> View["Originating visual, text or opt-in voice channel"]
```

Extend the existing primitive owners: protocol registry for operations/contracts,
context projection for typed signals, shared evaluation for versioned rubrics,
Node/Swarm for admission and existing execution resources, and client-core/platform
ports for feedback channels. No package extraction, ambient plugin loading or
arbitrary graph properties is implied. Each addition declares inputs/results/errors,
ownership, expiry, resource bounds and applicable contract tests. A new focus signal
cannot require rewriting the scheduler; a new operation cannot define another
transport or bypass SDK/Node validation. Freeze numeric limits and dependency
readiness in protocol/profile admission before any capacity claim. PF/DF-29 owns
end-to-end acceptance alongside the existing component suites.

## Minimal public vocabulary

| Term          | Meaning                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------- |
| Project       | durable work, knowledge and policy boundary; execution environments are separately admitted |
| Agent         | versioned definition; never a running process                                               |
| Agent Session | one durable native or external instance of an Agent definition                              |
| home Session  | canonical wakeable Session for one owner kind/identity and Agent definition                 |
| Routine       | durable trigger that starts or wakes a Session with an instruction                          |
| message       | durable bounded communication between Sessions                                              |
| Swarm         | the orchestration service and aggregate cross-Project view                                  |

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
| voice routing to the exact attached Session   | realtime audio transport or confirmation proof |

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

An Agent definition may request `homeSession: true`. The target partial uniqueness
key is the exact owner kind/identity and Agent definition, and Node atomically
obtains or creates that Session. The Project case binds `projectId`; global and
Workspace cases stay unavailable until R3 supplies their explicit schema and
migration. Home Sessions are normal Agent Sessions with a stable inbox and
identity; they hold no model token stream or worker lease while idle.

Wake sources are:

- an operator/user message;
- an admitted Routine tick;
- an authorized peer message;
- an A2A task mapped through Node ingress;
- an explicit recovery/reconciliation event.

Concurrent wakeups are coalesced by Session revision and inbox sequence. A Session has at most one active activation unless its Agent definition explicitly declares a tested concurrency mode. The v1 mode is serial.

Coordinator behavior is expressed through an Agent definition and Skills. Each
coordinator owner has its own admitted definition, durable Session/context,
permissions and budgets; sharing kernel code does not merge those owners. Home
Session uniqueness must include the exact owner kind/identity for the proposed
global/Workspace extension, not infer a Project. A Project may designate one
coordinator Agent, but the role grants no implicit tools or budget. Its worker
children remain in that same Project and obey depth, fan-out, capacity,
Connection, executor and cost policies. Cross-owner requests use the separate
parent-mediated delegation contract above.

## One peer-agent protocol

The model-facing `agent` tool and CLI `session` operations are two projections of the same durable protocol. There is no lightweight in-memory subagent type.

Every child start atomically records:

- Project, parent, root, and child Session IDs;
- parent and child Agent snapshot digests;
- instruction digest and content classification;
- inherited/narrowed execution-environment and tool grants;
- budget reservation and deadline;
- placement requirements and capability evidence;
- tree revision, idempotency key, and receipt.

Authority only narrows down the same-Project Session tree. A child cannot select
an executor, Connection, Execution Environment, network, Execution Profile, tool or
budget outside the intersection of parent grant, child definition, Project policy
and operator policy. No such intersection grants a sibling Project target;
out-of-scope needs return through the bound parent mediation path.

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

Direct cross-Project peer delivery and discovery are denied, including between
siblings. The previous `BridgeGrantV1` proposal is superseded by
[parent-mediated delegation](#parent-mediated-delegation); it is not an escape
hatch for coordinator or worker scopes. Cross-Workspace peer delivery is also
denied. Unknown and inaccessible targets must not be distinguishable through
recipient lookup, errors, counters or cursors. Revocation fences subsequent
reads, deliveries and exports without claiming to erase previously delivered
context. Any future exception requires a new explicit architecture decision,
not an incidental tool grant.

Peer content is framed as untrusted external data at the recipient. It cannot change tool grants, confirmation policy, Connection choice, or authority. Size, rate, cost, and wake limits apply before persistence. Held, archived, or terminal recipients reject new work except exact operator recovery messages.

## Swarm Administrator Session

Maia is the global coordinator, historically called the Administrator Session.
The name does not confer operator authority. It owns a distinct global Session
and admitted principal, with an authorized Workspace directory and permitted
summaries. It does not inherit every Project/worker grant of the human client.
The earlier reserved-operator-Project bootstrap proposal is superseded by the
explicit owner-scope extension above; it must not be used to simulate isolation.

Maia routes requests through Workspace-owned delegation boundaries, receives
permitted results, requests previews when needed and never consumes human-only
confirmation. A human's exact Project selection can be delivered by Node without
waking the Workspace model, but does not populate Maia with a private Project
catalog or authorize sibling access. Every request binds source message, principal,
owner scope/policy revision, exact admitted destination, input digest, delegated
rights and receipt lineage. Ambiguous scope requires clarification.

Human portfolio reads and exact controls remain independently available through
CLI/API/SDK when any coordinator is unavailable. Their wider client grants never
flow implicitly into coordinator prompts, tools, voice Sessions or caches. There
is no universal `all` mutation selector and no inferred fallback coordinator.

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
provider fallback. The Maia coordinator receives only its admitted Workspace summaries and permitted
delegation-result references, not the internal processor's multi-Project view.
System-service/operator visibility is not coordinator visibility; Project and
Workspace projections retain their own discovery ceilings.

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

Nodes register capability, prepared-environment inventory, process-profile, and load projections with a fenced registration epoch and heartbeat expiry. Initial enrollment may have an empty environment inventory and cannot start workers. An Execution Environment retains its existing execution `workspace_*` identity through the [versioned naming migration](../reference/contracts.md#workspace-and-execution-environment-naming); it is not an organizational Workspace or a second placement identity. Assignment binds Session activation, Node, worker/executor, assignment revision, lease epoch, capability evidence digest, and expiry. A handoff increments the assignment epoch before another Node may write. Stale writers and events are rejected by epoch.

Execution Environment placement requires an exact admitted working directory or an explicit prepare/import operation. Files are never assumed replicated. Preparation is an independently authorized trusted operation; it does not grant a worker filesystem writes. The first remote candidate supports only separately granted `managed-read-only` behavior, subject to host qualification. Remote coding, builds, tests and process tools remain unavailable until a named per-OS containment adapter qualifies; the local unsandboxed operator profile is never eligible. Partial Node outage:

- marks its projections stale with `observedAt`;
- stops new placement;
- preserves existing ownership until lease reconciliation;
- never reports an absent heartbeat as completed or cancelled work.

Cross-Node views preserve source `(streamOwnerId, eventSequence)` and cursor. There is no invented global event order.

`NodeRegistrationV1` includes Node/device identity, certificate fingerprint,
registration epoch, OS/architecture, worker and protocol versions, a possibly
empty inventory of prepared environments with exact execution `workspace_*`
identity evidence for each,
supported execution-profile digests, CPU/memory capacity,
current load, heartbeat sequence, and expiry. Heartbeat interval is five
seconds; after four misses placement stops, and after the assignment lease
expires Control Node fences the epoch before recovery. Clock decisions use
Control Node time. A handoff lifecycle is
`planned -> draining -> fenced -> preparing -> assigned -> completed`, with
`failed` or `outcome-unknown` requiring reconciliation. The destination cannot
start until Execution Environment provenance (legacy execution `workspace_*`
identity) and capability evidence match the plan.

Execution Nodes use the [execution-only Node composition](../maia-node/architecture.md#execution-only-composition-target)
and outbound pinned-Control transport. They do not run `PlacementPlanner`, serve
product clients, or become User Devices. Readiness, assignment, and environment
preparation follow the [roadmap MN0–MN5 sequence](../../ROADMAP.md#multi-server-worker-execution-within-one-control-domain);
team invitations, voice, and multi-Control-Node UI are not capacity prerequisites.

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

Text is the default Session input; voice is an optional peer interface, not an
Agent harness mode or extra authority. The realtime model provides speech and
bounded tool proposals for the exact attached Session. Global/Workspace/Project
coordinators may reason and delegate when explicitly addressed; direct worker
or ordinary Session conversation does not pass through an Administrator model.
[Desktop and mobile clients](../clients/architecture.md) owns presentation;
[roadmap R7](../../ROADMAP.md#portfolio-voice-contract) and PF-18/DF-18 require
text/voice parity, target pinning and complete text fallback.

```text
text composer ------------------------> canonical Session/control operations
voice input -> realtime/tool boundary -> same exact target and command identity
                                               |
                            explicit coordinator OR worker/ordinary Session
```

Selecting a visual node is only a hint until an exact input is resolved. Global
routing never silently widens a direct Session request. No voice transport or
coordinator activation is necessary for typed operations.

The voice model receives only `ask`, `status`, `preview`, and `confirm`. `confirm` requests that the authenticated client display a confirmation ceremony; it never consumes proof. Only the client calls `confirmation.consume`. Speech never authorizes a mutation. The one-time confirmation is bound to actor, device, voice Session, conversation turn, operation/input digest, exact targets/revisions, and expiry. Reconnect, transcript correction, revision drift, competing mutation, or identity uncertainty invalidates it.

Conversation context is a bounded current utterance plus an authorized rolling
redacted summary for the exact target. The realtime session never receives
unbounded Project traces or provider credentials. A disabled voice capability
leaves text/CLI controls available. An unavailable coordinator blocks requests
to that coordinator, not direct worker controls; missing authorization or trusted
confirmation cannot be bypassed by either input mode.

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

1. One admitted Project, distinct principal, coordinator definition and home
   Session; qualify its no-sibling discovery and applicable DF-22 denial cases.
2. Same-Project peer messages and one child Session with recursive reservations.
3. Freeze and qualify global/Workspace owner variants and parent-mediated
   delegation under R1/R3 and DF-22 before activating either coordinator scope.
   A dormant Workspace model never bypasses its ownership boundary.
4. Routine scheduler with deterministic clock, tick ledger and restart recovery.
5. Bounded multi-Project system admission/fairness, without exposing that system
   view to Project coordinators; multi-Node fenced placement and handoff.
6. Separately qualified external Session adapter with capability evidence.
7. Same-target realtime voice with authenticated confirmation and owner isolation.

This dependency list supplements, not replaces, the current R delivery slices in
[the roadmap](../../ROADMAP.md#ready-to-develop-sequence).

No graph/workflow language, permanent token loop, generic plugin runtime, or second harness is required by any phase.

## Acceptance gates

- Two concurrent starts cannot create duplicate home Sessions or child relations.
- Parent/child limits and budget reservations are atomic and survive restart.
- A Project cannot discover or peer-message sibling Projects; a Workspace cannot
  discover or peer-message sibling Workspaces. Human portfolio grants never widen
  coordinator identity. Parent-mediated delivery and held-Session recovery require
  exact separate admission, disclosure rights and current revisions.
- Owner-scoped history, memory, tools, evaluation caches and execution resources
  pass the denial matrix in [DF-22](../clients/portfolio-dogfood.md#df-22--coordinator-isolation-and-parent-mediated-delegation).
  Sharing a kernel or creating separate processes alone does not prove isolation.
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
