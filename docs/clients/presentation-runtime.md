# User-level Maia and isolated presentation runtimes

> **Status:** user-approved migration target, not implemented or release-qualified.
> json-render is selected for full product-UI composition; Jev is the intended
> semantic presentation evaluator. This document installs nothing, reserves no
> callable API, and claims no performance or isolation test has passed.

## Decision and scope

One personal Maia coordinator belongs to the authenticated user within an exact
Control Node authority. Desktop and mobile are replaceable presentation clients,
not separate brains or backends. The same user-level home Session survives client
reconnects; idle does not mean a continuously running model. Independent Control
Nodes are not implicitly federated. User identity/home-Session admission remains
part of R3, not an inference from the current local bearer or a synthetic Project.

Maia discovers only its authorized Workspace directory and permitted summaries.
Workspaces own Projects and may own multiple ordinary Sessions with no Project,
repository, Execution Environment or coordinator. Each Session has one exact
owner and private history. A human's broader read rights are not inherited by a
coordinator, Jev request or worker. Parent-mediated delegation preserves owners;
inspecting a Project does not silently attach its brain or move a conversation.
See [Session ownership](../reference/contracts.md#ordinary-workspace-session-ownership)
and [coordinator isolation](../maia-swarm/architecture.md#coordinator-ownership-and-visibility).

**Full migration** means one json-render catalog and rendering path for all
product-view composition, including deterministic shell/navigation/settings
composition, conversation content, cards, forms and inspectors. Do not retain a
parallel legacy dashboard or use json-render only for optional chat artifacts.
It does **not** mean AI generates every view or owns platform behavior:

- Fixed, authored catalog components implement connection/target indicators,
  trusted confirmations, receipt displays and accessibility. Their sensitive
  inputs and placement are controlled by trusted composition, never model props.
- Canvas, terminal, audio and other specialized engines remain authored components
  behind the catalog; do not rewrite their engines as JSON elements or create
  a component per graph entity/output chunk.
- Platform bootstrap, native permission ceremonies and a minimal renderer-crash
  recovery boundary may remain outside json-render. Record these narrow exceptions
  in the migration inventory, not a second product UI. The public marketing site
  is not an authenticated product client and is outside this migration.
- Local deterministic specifications keep navigation, manual controls and trusted
  chrome available when Jev or remote presentation composition fails. Offline
  cached data is visibly stale; offline UI does not invent mutation capability.

## Apps and authority

Node returns a versioned, json-render-compatible presentation specification
through public SDK operations. It sends data, not React code or a remote module.
Node owns the presentation contract and authorized source data; its critical
process does not need to execute expensive presentation/model work. Registered
client components render the specification through client-core Effect services.

```mermaid
flowchart TB
    User["User"]
    Desktop["Desktop UI engine"]
    Mobile["Mobile UI engine"]
    Core["Effect client-core and public SDK"]
    Node["Independent Maia Node authority"]
    Maia["User-level Maia Session and activation"]
    Workers["Supervised execution workers"]
    Present["Bounded presentation worker and Jev adapter"]
    Catalog["Versioned approved component catalog"]

    User --> Desktop
    User --> Mobile
    Desktop <-->|"specifications, data, explicit actions"| Core
    Mobile <-->|"specifications, data, explicit actions"| Core
    Core <--> Node
    Node --> Maia
    Node --> Workers
    Node --> Present
    Catalog --> Present
    Catalog --> Desktop
    Catalog --> Mobile
```

The diagram shares code/contracts, not one mutable client-core instance. Each
client owns its own Effect scopes, projection, drafts, focus, media and cursor.
No product client reads Node storage or connects to worker/provider process pipes.
Voice-provider media remains a separately admitted platform transport; this does
not require retaining or proxying all audio through Node.

## One contract, separate client views

Use one protocol/component vocabulary with independently bound view instances,
not one mutable JSON document broadcast to all clients and not a new schema for
every viewport. Shared Node state and Session history coexist with independent
focus, panels, pins, drafts, playback and observations.

A view must bind the authenticated user/device/client, Node identity/epoch,
Session when applicable, exact owner/target set, view/request identity, catalog
version/digest, authorization-policy revision and selection generation. Freeze
actual fields, schemas and finite limits in the
[protocol contract](../reference/contracts.md#client-presentation-contracts).
Client-declared capabilities can reduce presentation choices, never widen grants.

Most responsive layout is local: `WorkerComparison` can be side-by-side on Desktop
and stacked on mobile. Node considers a bounded capability/catalog profile only
when a component or interaction genuinely differs. Opening an inspector on one
client must not navigate another. Cross-device focus/playback synchronization is
not implicit; voice deictics such as "this worker" bind to the originating view's
exact target and generation, not a global focus singleton. Merely browsing leaves
the attached conversation unchanged; switching conversations is explicit.

```mermaid
flowchart TB
    Truth["One authoritative resource state"]
    Contract["One protocol and component catalog"]
    DV["Desktop view instance: compare workers"]
    MV["Mobile view instance: attention inbox"]
    D["Local wide layout and Desktop focus"]
    M["Local compact layout and mobile focus"]
    Truth --> DV
    Truth --> MV
    Contract --> DV
    Contract --> MV
    DV --> D
    MV --> M
```

Reuse templates and safe results rather than launching a coordinator or Jev call
per connection. Cached results require an authorization-safe equivalence key:
Node/epoch, exact principal/export audience and owner visibility, policy revision,
source revisions, normalized request/rubric and catalog digest. Never share across
users or owner boundaries just because prompts match. Policy changes invalidate
in-flight results and caches. Subscriber detachment cancels only its delivery;
reference-counted shared work stays owned while another admitted consumer needs
it, within its original deadline and budget. Coalescing is not mutation dedupe or
authority to retry an uncertain provider effect.

## Voice-led experience

Text remains the default and complete fallback; microphone capture begins only
on explicit activation. All supported Session owners use the same conversation
foundation. No additional history or hidden global-coordinator hop is introduced
for voice in a Project, worker or ordinary Workspace Session.

1. "What needs attention in Studio?" immediately displays capture/transcript
   status, then an honest acknowledgement while authorized reads run.
2. Node facts populate bounded attention cards. Spoken summaries cite the same
   coverage and revisions; unavailable usage or unseen work stays unknown.
3. "Compare those workers" selects an eligible comparison. Ambiguous references
   ask; exact targets need no model evaluation.
4. "Open the reviewer" updates only the originating view after exact resolution.
   Partial speech can show provisional hints, not repeatedly steal focus.
5. "Stop that worker" proposes an admitted operation against the exact incarnation.
   Only the trusted confirmation path can approve it; spoken model output and
   an ordinary answer cannot substitute for confirmation.

Pinning, a newer user action, changed target, policy revocation or an edited draft
invalidates incompatible delayed presentation results. Mandatory failures,
confirmations and unknown outcomes cannot be hidden by ranking. Stop speech,
stop capture, interrupt a turn and cancel a worker remain distinct operations.
Playback is local to the initiating client unless explicitly shared; connecting
a phone must not make it speak every Desktop response. Submitted text follows
Session retention; persisted voice transcripts require opt-in. Unsent drafts stay
in memory and raw audio remains unretained by default.

## Client focus graphs and input binding

**Target, not a new authority or shared client state.** Each Desktop/mobile client
maintains an ephemeral typed focus graph: open views/panels, selected resource IDs,
active conversation/Session, pins, relevant recent navigation, foreground/presence
signals and notification preferences. Multiple views and multiple devices are
normal; there is no single global focus. Client-core Effect services own signals,
not imperative renderer business logic. Graph nodes/edges describe local UI context,
not ownership or execution dependencies. Do not capture raw drafts, audio, clipboard,
keystrokes or arbitrary screen content as background context.

Submit a bounded focus snapshot with input or a coalesced meaningful context update
through the public SDK. Bind authenticated client/device, view/conversation identity,
selection generation, source revisions, observed age and expiry. Node validates
fields, size/rate, TTL and source access before using or exporting it. Client signals
are untrusted hints, not proof of grants, attention or read acknowledgement. A broad
human snapshot is filtered to the receiving coordinator's scope before evaluation.
Missing/stale context triggers exact-target handling or clarification, never a guess
that broadens scope. Default retention is ephemeral; admitting focus must not create
a browsing-history or transcript store.

Freeze the relevant input snapshot so a later focus change cannot retarget queued
work or a confirmation. New focus can affect future feedback only after delivery
revalidation; it cannot move another client's selection or draft. Node retains
original request/branch/view lineage for results even when the originating UI closes.
[Swarm](../maia-swarm/architecture.md#journal-driven-acknowledgements-and-feedback)
owns whether to show, group, defer or speak; client adapters enforce local consent,
accessibility and originating-device policy. Visual resource updates are the default;
text/voice interruption is selective. Closing a client stops its media, not Node work.

## Jev and deterministic composition

Use the existing [Node semantic evaluation owner](../maia-node/architecture.md#shared-semantic-evaluation),
not a renderer-owned model backend. The coordinator handles open-ended reasoning
and conversation; Jev supplies bounded Choice, Score and Boolean/Noul judgments.
Jev selects supplied targets, view variants or relevant evidence. It does not
write React/CSS, generate arbitrary layouts, grant permissions or establish truth.

Code filters candidates by authorization before evaluation and deterministically
assembles approved component IDs, safe options and exact resource references.
Independent questions may share one bounded evaluation; evidence-dependent work
requires separately admitted follow-up. Reuse unchanged judgments rather than
calling on every render, client connection, audio chunk or resource event. Include
no-match/clarification, provider-specific uncertainty and typed failure paths.
Confidence is not correctness or permission. Freeze export consent, deadlines,
cumulative spend and cancellation/outcome-unknown policy before live use.

The [end-to-end flow](../maia-swarm/architecture.md#end-to-end-flow-and-extension-boundaries)
is canonical for routing, execution and feedback; presentation is one consumer.
LLM + Jev are required for the corresponding automated mode, not for basic rendering,
manual operations, authoritative resource updates, trusted confirmation or tracking
already-admitted workers. On required dependency failure, show AI unavailability and
retain deterministic manual views rather than silently continue autonomous scheduling.
A slow optional explanation or presentation job never blocks execution or receipts.

## Specifications, data and actions are separate

Maintain three explicit boundaries:

| Boundary     | Input                                                                     | Output / invariant                                                        |
| ------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Presentation | Bounded explicit view request, authorized candidates and admitted catalog | Node-validated specification/patch stream; no runtime authority           |
| Resources    | Exact authorized SDK queries and observations                             | Typed snapshots/events, source revisions, coverage and receipts           |
| Actions      | Explicit user interaction with a registered handler                       | Local navigation or an ordinary SDK operation; Node revalidates authority |

A generated `WorkerCard` references an exact worker and reads its status from the
read-only Node projection; a model cannot supply authoritative `completed` data.
Do not let specification patches or renderer `$state` writes alter that projection,
trusted confirmation fields, SDK credentials or selected mutation targets. Render
model-authored explanation as advisory content, separate from authoritative labels.
No arbitrary network URLs, dynamic code/modules, raw SDK method strings, automatic
on-mount effects or unsanitized HTML are admitted by the catalog. Rendering never
executes a mutation. Allowed actions are finite, mechanically mapped to the
registry and independently authenticated when invoked.

Presentation patches use a finite, versioned, allowlisted subset of upstream
SpecStream/JSON Patch behavior; do not assume every upstream expression/function
or patch opcode is safe. Validate incremental and final structure, references,
paths, nesting, bytes, component count, allowed props and sequence before visible
commit. Freeze base revision, per-view sequence and reset semantics. Invalid,
reordered, duplicated, stale, cancelled or truncated streams cannot partially
activate controls, mutate data, or destroy a retained safe view. Unknown catalogs
fail closed with a compatible deterministic fallback or explicit unavailability.

Data changes update bound components without another layout generation. The
resource graph is an authorized read projection, the orchestration task graph is
an operation input, and the client scene is geometry. They are not interchangeable:

```mermaid
flowchart LR
    Query["Bounded authorized graph query"] --> Facts["Node GraphSnapshot target<br/>entities, relationships, revisions, coverage"]
    Facts --> SDK["Public SDK and resource observations"]
    SDK --> Projection["Bounded client projection"]
    Projection --> Tree["Workspace and Project tree"]
    Projection --> Board["Task board and attention list"]
    Projection --> Scene["Specialized SwarmScene renderer"]
    Projection --> Detail["Exact inspector with separately authorized content"]
    RunInput["Task graph plus exact execution bindings"] --> RunCreate["Existing createOrchestrationRun binding"]
    RunCreate --> Run["Run aggregate and receipt"]
```

## View-to-SDK and input-output inventory

**C** means an existing SDK symbol was observed, not runtime availability,
Desktop/mobile exposure or release qualification. **P** means a planned contract;
exact missing operation names remain TBD, not invented callable APIs. Inputs and
outputs below are field/type summaries, not replacement schemas. The implementation
inventory must mechanically resolve each row to protocol schemas, risk/exposure,
SDK binding, platform admission and tests before marking the view migrated.

Current organizational Workspace reads use `container.*` and `containerId`.
Current `workspace.*`/`workspaceId` remain execution contracts until R1b qualifies.
Do not adapt the UI by silently reinterpreting either namespace.

| Product view                                               | SDK / wire boundary                                                                                                               | Important input -> output                                                                                                                                  |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace directory                                        | C `listContainers` / `container.list`                                                                                             | `limit`, optional cursor -> `ContainerListResult` page                                                                                                     |
| Workspace overview / Project directory                     | C `showContainer` / `container.show`                                                                                              | `containerId`, bounded page -> container, Project summaries, next cursor                                                                                   |
| Project directory / detail                                 | C `listProjects`, `showProject` / `project.list`, `project.show`                                                                  | Page or `projectId` -> Projects / Project and repositories                                                                                                 |
| Project Session list / identity                            | C `listSessions`, `showSession` / `session.list`, `session.show`                                                                  | `projectId` and page / `sessionId` -> Session page / Session                                                                                               |
| User-level Maia / Workspace ordinary and coordinator chats | P owner-aware Session and history extension                                                                                       | Exact user/owner/Session and bounded history cursor -> isolated durable conversation                                                                       |
| Session activity / turn result                             | C `listSessionEvents`, `showTurn`                                                                                                 | Session event cursor / `turnId` -> events / Turn state and bounded output; not full streaming chat history                                                 |
| Managed text/voice request                                 | C `previewVoiceManagedTurn`, `confirmVoiceManagedTurn`                                                                            | Scope/prompt digest, Project/Session revision, utterance and tool-call identity -> bound preview; explicit proof -> turn result and receipt                |
| Voice context / tools                                      | C `showVoiceOrchestratorContext`, `callVoiceOrchestratorTool`                                                                     | Admitted active context / raw bounded scoped call -> Node prompt, exact tool projection / typed result                                                     |
| External Pi relay review                                   | C `previewVoiceToPi`, `relayVoiceToPi`, `reconcileVoiceToPi`                                                                      | Exact relay scope/proof/original command -> preview / acknowledgement / reconciliation; dispatch remains separately gated                                  |
| Current execution context                                  | C `showWorkspaceContext`, `selectWorkspace`                                                                                       | Empty read / exact execution and active-context fences -> server context / receipt-bound replacement; not organizational chat selection                    |
| Runs / tasks / dispatch                                    | C `listOrchestrationRuns`, `showOrchestrationRun`, `listOrchestrationTasks`, `showOrchestrationTask`, `showOrchestrationDispatch` | Execution scope/page or exact run/task -> run aggregate, task page/detail or dispatch                                                                      |
| Worker list / inspector / steering                         | P generalized worker and incarnation-bound control contracts                                                                      | Exact owner, worker/activation/incarnation, revision and bounded page -> `WorkerSnapshot` / receipted control; Session list is not worker inventory        |
| Execution Environment list / detail                        | C `listWorkspaces`, `showWorkspace`                                                                                               | `projectId` and page / execution `workspaceId` -> execution metadata/checkouts                                                                             |
| Profiles / execution policy                                | C `readExecutionCatalog`, `showWorkspaceExecution`                                                                                | Empty catalog read / execution ID -> profiles, providers, policies / binding and resolution; not a server inventory                                        |
| Placement / worktree / checkpoint                          | C `showExecutionPlacement`, `showExecutionWorktreeStatus`, `showExecutionCheckpoint`                                              | Exact operation-specific IDs -> protocol-owned placement/worktree/checkpoint results                                                                       |
| Control status / Execution Node fleet                      | C `status`; P fleet/enrollment/capacity/lease contracts                                                                           | Explicit SDK connection / admitted scope -> Node status / planned `ExecutionNodeSnapshot` and capacity                                                     |
| Terminal                                                   | C `listTerminals`, `showTerminal`, `readTerminal`, `listTerminalEvents` and admitted controller/input/resize/signal/close methods | Exact terminal, independent event/chunk cursors and controller authority -> metadata/output/events or receipt; retained candidate is not currently mounted |
| Questions / choices                                        | C `listInteractions`, `showInteraction`, `respondToInteraction`, `cancelInteraction`                                              | Project/Session/page or exact interaction/revision/command/answer -> question/detail or recorded answer receipt, never execution permission                |
| Receipts / uncertain outcomes                              | C `getReceipt`, `listReceipts`                                                                                                    | Original `commandId` / bounded list -> exact receipt / no-payload summaries                                                                                |
| Project notes / invocation context                         | C `listProjectContext`, `showProjectContext`, `recordProjectContext`, `showCurrentContext`                                        | Project/page/note or authenticated invocation -> notes/context; record uses original command and receipt                                                   |
| Agent definitions / prompts / rules / Skills               | P versioned resource catalog and admitted loads                                                                                   | Owner, reference and version -> definitions, provenance and availability                                                                                   |
| Effective tools / grants                                   | P Session/activation tool-manifest read; C `previewAgentPermission`, `confirmAgentPermission`                                     | Exact context / revision-bound permission proposal -> `ToolDescriptor` projection / preview and receipt                                                    |
| Knowledge / memory / learning                              | P owning learning/resource operations                                                                                             | Owner, query, admitted version and policy -> bounded records, provenance, correction/revocation state                                                      |
| Context / configuration inspector                          | P resolved projections beyond current invocation read                                                                             | Owner/Session/activation -> `ContextManifest`, `ResolvedConfigurationSnapshot`, sources/digests/omissions                                                  |
| Routines / schedules / connectors                          | P routine/connection operations                                                                                                   | Exact owner/resource, trigger scope and bounds -> admitted configuration, lifecycle, runs and receipts; demos are not runtime support                      |
| Artifacts / changes / tests / integration                  | P evidence and integration contracts, reusing existing execution reads                                                            | Repository/ref/attempt/artifact -> bounded diffs, artifact references, test evidence and explicit invalidation                                             |
| Provider pools / usage / budgets                           | C `listProviderPools`; P complete usage/budget views                                                                              | `ProviderPoolListParameters` / bounded scope and time -> pool result / known usage, reservations and unknowns                                              |
| Unified attention / graph / timeline                       | P aggregate observation and graph contracts                                                                                       | Authorized query, exact roots, bounded traversal/content policy -> snapshots, causal records, watermarks and coverage                                      |
| Security / audit / storage recovery                        | P domain-specific authorized projections and mutations                                                                            | Exact scope/epoch/operation -> policy/evidence/recovery plans and receipts; no arbitrary admin bridge                                                      |
| Pairing / connection management                            | P bootstrap, secure-storage and client-core directory ports, then SDK                                                             | Explicit Node identity and authenticated pairing -> connection; never a clone, silent authority switch or Node shutdown on UI close                        |
| Preferences / accessible navigation / media controls       | Local authored catalog components through Effect platform ports                                                                   | Local explicit input -> presentation/media state; no durable domain mutation                                                                               |

All supported mutation views reuse their owning operations. Container/Project
create and rename use existing preview/confirm bindings; Session lifecycle and
turns use their exact admitted methods. Terminal control, execution relocation,
Agent permission and future worker/routine/knowledge/integration actions retain
their own authority and reconciliation contracts. A nearby existing method is not
a substitute for a missing operation. No generic `updateGraph`/`executeAction`
backend is introduced.

### Transport and snapshot compatibility

The existing operation transport is an authenticated `POST /api/v1/operations`:
request envelope `protocolVersion`, `kind: request`, `messageId`, and
`payload: { method, parameters }`; correlated response contains `ok/result` or a
structured error. SDK methods return validated typed results, not the transport
envelope to be manually parsed in views. Normal request options retain cancellation
and correlation; post-dispatch uncertainty is not proof of failure.

C `subscribeNodeApiObservations` in the Node-only SDK adapter uses the exact
`observe.events` stream at `/api/v1/observations`. Its bounded frames include
aggregate-revision snapshots, transition metadata, heartbeat, gap, reset, error
and summary. This is not rich chat content or the complete resource graph, and
its presence does not grant a Desktop renderer or mobile transport admission.
P `client.observations.snapshot/subscribe/session/pipeline` remains the target
aggregate API described in the [SDK README](../../packages/sdk/README.md#target-observation-client).
Presentation operations and their SDK bindings still need to be frozen; do not
reuse observation frames as unversioned executable UI patches.

Planned resource projections include Workspace, Project, Session, Worker, Task,
Execution Environment, Execution Node and Execution Profile snapshots plus tool,
context and configuration manifests and `GraphSnapshot`. Their exact schemas
must preserve typed owner identities, bounded pages, revisions, freshness,
coverage, redaction and source watermarks. These are not claimed current exports.

## Failure isolation and independent lifetime

Node is an independent supervised service, not an app-window child whose cleanup
stops the authority. Closing/updating a client releases its own media, reads and
subscriptions, not admitted durable tasks, coordinator activations or workers.
Reopening reads history and reconciles original receipts; it does not redispatch
work. Worker leases/heartbeats belong to Node and the execution supervisor, not
to UI presence. A pending confirmation may expire, never auto-approve on disconnect.

Renderer failures affect only the relevant client/view; an outer recovery control
still reports the failure. Server-side expensive spec generation/evaluation must
run as bounded supervised presentation work outside Node's critical process when
process-crash/memory isolation is claimed. Reuse existing Node-owned worker and
Effect service boundaries, not a second authority/service framework. Catching a
Promise rejection or using an Effect fiber alone is not process isolation.

| Fault                                           | Required result                                                                               |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| One UI engine crashes, closes or upgrades       | Other clients and admitted Maia/worker work continue                                          |
| Invalid spec, patch flood or renderer exception | Offending view rejected/fenced; deterministic recovery and authoritative state unchanged      |
| Jev timeout/outage/budget exhaustion            | Affected AI mode unavailable; deterministic views/manual controls remain, no hidden fallback  |
| Presentation worker crashes or exceeds memory   | Its bounded requests fail; Node control and other workers remain available                    |
| Transport loss after mutation dispatch          | Preserve original command and unknown outcome; reconcile, never blind replay                  |
| Control Node loss                               | Clients show stale/unknown; workers obey finite lease/fencing policy, no second authority     |
| Shared host/OS failure                          | Local processes may fail together; remote authority/capacity follow their own failure domains |

Independent processes do not promise immunity to shared CPU, memory, network or
host failure. Full containment and remote execution remain separately qualified.

## Multi-client admission and performance contract

The requirement is **no cross-client correctness coupling and bounded, measured
performance isolation**, not physically impossible zero shared-resource contention.
Use one bounded aggregate subscription per client/Node context, not one stream
per worker, card or Session. Device count never changes worker/provider emission.

- Node enforces finite per-view, per-client, per-principal and global quotas for
  connections, reads, queued bytes/records, spec elements/patches, graph expansion,
  model calls, CPU work and concurrent presentation jobs. Multiple connections
  cannot evade a principal's budget. Freeze numeric limits in protocol/profile
  admission before implementation and exercise limit-plus-one.
- Give healthy clients fair bounded service; reserve control/receipt/lease handling
  independently of optional presentation work. There is no unbounded broadcast
  await, global mutable view lock or renderer acknowledgement in the worker path.
- A stalled consumer exhausts only its queue, receives typed saturation/gap/reset
  and is disconnected when necessary. Diagnostic coalescing never silently drops
  required authoritative transitions; snapshots/cursors recover coverage.
- Cap composition/evaluation cost and aggregate memory, not just outbound bytes.
  Cancel stale queued work before admission, bound cache entries/TTL and reclaim
  disconnected view state. Enforce deadlines on speculative follow-ups and reset
  storms; never spawn a model call per connection or retry uncertain paid effects.
- Rendering uses client-local frame coalescing and bounded scene/timeline queues.
  Other clients' viewport changes do not trigger this client's layout or data fetch.

**Qualification targets, not observed results:** DF-28 tests 1, 2 and at least 8
simultaneously admitted clients on each declared host/platform profile, plus 2x
its frozen connection/admission ceiling as overload attempts. Keep the DF-20
worker/data workload identical in paired baseline/noisy-neighbor runs. A profile
unable to admit the declared minimum remains blocked for this claim, not silently
reported as passing a smaller test.

Healthy-client observation-to-visible p95 stays below the existing 250 ms Desktop
and 500 ms mobile bounds, and p95 latency for healthy-client reads, committed
observations and worker dispatch/receipt handling increases by at most 10% from
its matched baseline. Focus latency retains 100 ms Desktop / 150 ms mobile bounds.
Use at least five paired runs with frozen hardware, build, seed, offered rates,
warm-up, sample counts and duration; retain distributions and absolute values,
not only averages. Hold healthy traffic constant while one offending client stalls,
floods, reconnects, submits oversized specs or repeatedly requests evaluation.
Correctness, zero unauthorized effects and bounded-memory assertions are exact.
No host profile is qualified by a timing-only verdict or an unmeasured "fast" claim.

If a budget fails, reduce unnecessary work or improve admission/fairness; do not
weaken bounds during the run or hide missing events. Supported capacity and its
limits must be reported with evidence. Tests use deterministic services first;
real hardware/provider/audio measurements require separate permission.

## Dependency and delivery gates

The user explicitly selects json-render adoption and Jev-backed adaptive runtime.
Use the minimum reviewed official packages needed by the real shared Expo/Tauri
and native consumers; freeze versions, integrity, licenses, provenance, transitive
closure, platform compatibility and rollback before changing dependencies. No new
package is installed by this documentation change and unrelated services/providers
are not approved.

Upstream catalog examples use Zod. Qualify an official or mechanically generated
boundary from Maia's canonical Effect schemas; never hand-maintain duplicate
operation validators or weaken strict object/byte/proof checks. If compatibility
requires another validator/dependency or cannot preserve the contract, report the
precise gate and obtain approval before implementation. Do not fabricate a bridge.

Use json-render's low-level compilation/rendering capabilities behind Effect;
its example `useUIStream` fetch loop and `/api/generate` server must not become a
parallel application HTTP backend, model client or lifecycle owner. Shared catalog
metadata is presentation vocabulary only: protocol remains authoritative for
operations, risk, errors and exposure. Start with existing packages; no speculative
UI package, plugin loader or generic workflow framework.

Delivery is [R9a](../../ROADMAP.md#r9a--full-json-render-ui-and-isolated-client-engines)
in protocol -> SDK -> Node -> headless contract fixtures -> product projections,
with any business operation completing its normal CLI-first slice. R10a supplies
Jev evaluation; R10b supplies adaptive consumers. Deterministic full renderer
migration need not wait for live Jev or every future resource view. PF-27/DF-27 own
full view/catalog migration; PF-28/DF-28 own isolation and noisy-neighbor acceptance.

## Upstream evidence and source owners

Upstream docs inspected for the design, not integration qualification:

- [json-render catalogs](https://json-render.dev/docs/catalog): vocabulary of
  registered components, actions and functions.
- [json-render streaming](https://json-render.dev/docs/streaming): SpecStream
  JSONL patches and low-level compiler; not Maia's authority contract.
- [json-render React Native](https://json-render.dev/docs/api/react-native): native
  renderer availability is not proof of Expo/Tauri/mobile parity.
- [TypeSafe primitives](https://docs.typesafe.ai/primitives.md) and
  [function selection](https://docs.typesafe.ai/cookbooks/function_calling.md):
  typed bounded judgments rather than free-form UI generation.

Current source owners: [client](../../apps/client/README.md),
[Desktop](../../apps/desktop/README.md), [client-core](../../packages/client-core/README.md),
[SDK](../../packages/sdk/README.md), [protocol](../../packages/protocol/README.md)
and [Node](../../services/node/README.md). The existing
mounted UI inventory (local, unpublished) is historical candidate evidence,
not permission to skip states or claim planned views are mounted. Preserve its
baseline/review artifacts and coordinate its owner rather than overwriting them.
