# Portfolio control — user stories

Status: remaining product acceptance specification. These stories are not shipped
capability claims. [Roadmap R0–R10](../../ROADMAP.md#ready-to-develop-sequence)
orders implementation; [DF suites](./portfolio-dogfood.md) define repeatable
validation. Existing container/Project metadata is reused, not reimplemented.

## Shared model and acceptance rules

Workspace exclusively means the organizational scope grouping Projects (current
`container_*` identity). Execution Environment means a checkout, worktree or
admitted private working directory (legacy execution `workspace_*` identity);
Execution Node is its host and Execution Profile its permission/containment policy.
Projects hold durable work; Sessions hold conversations; activations/assignments
bind exact execution resources. Names can collide. Multiple Workspaces do not imply
multiple Control Nodes. The [versioned naming migration](../reference/contracts.md#workspace-and-execution-environment-naming)
changes no current API availability; PF-25 covers its future qualification.

Use the same scenario throughout: **Studio** contains **Website** (web and API
repositories) and **Design system**; **Personal** contains **Website** (different
identity) and **Research** (no repository). The **master VPS** hosts the one
Control Node and optional VPS-local workers. The Desktop computer has a separately
enrolled execution supervisor for local-to-user workers; **Build A** and **Build B**
are additional enrolled servers. A restricted client can
access only Studio/Website and Build A's authorized assignments. All names and
content are synthetic; fixtures capture actual created IDs rather than guessing.

Every story must:

- Resolve exact scope on Node before effects; UI focus and speech context are
  hints. Preserve user/client-specific context and already-open command targets.
- Use supported registry operations through SDK, with built CLI parity before
  UI/voice. Text is the default composer and full fallback in every Session kind;
  optional voice uses the same exact target and lifecycle. Unsupported features
  return a typed denial, not fake progress.
- Bind confirmation to actor, normalized input, target set, policy/revisions and
  expiry; preserve idempotency and original receipt on retry. Split multi-target
  outcomes are explicit; no hidden global mutation or distributed transaction.
- Distinguish source accepted, queued, running, waiting, stopped, failed, stale,
  unknown and completed according to owning contracts. No model may invent state.
- Preserve grants, policy, containment, retention and usage limits. Read/download,
  provider export, execution and sharing are distinct capabilities.
- Cover happy path plus denied, expired, stale, duplicate, interrupted and
  unsupported paths. Accessible rendered interaction and native tests supplement
  API tests; screenshots and model summaries alone do not pass.

## PF-01 — See my whole portfolio

**As a user**, I want to see what needs attention across Studio and Personal,
without opening every Project or worker.

**Journey:** open portfolio → inspect authorized Workspace/Project summaries →
filter failures, approvals or finished outputs → open an exact item → return.

**Pass:** bounded paginated snapshots show actual work counts, server placement,
usage when known, freshness/coverage and pending approvals. Different Website
Projects remain distinguishable. Viewing another Project does not retarget work,
clear drafts or wake a coordinator. Empty, denied and disconnected are distinct.
A restricted client never sees hidden names, counts, cursors or artifact content.
**Delivery:** R1/R9; DF-01, DF-02, DF-09.

## PF-02 — Organize and prepare work

**As a user**, I want to create or rename Workspaces and Projects, including a
Research Project with no repository, without losing existing history or files.

**Journey:** use accepted create/rename operations → reopen from Node → prepare
an exact repository checkout or admitted private working directory when needed.

**Pass:** metadata creation changes no filesystem or worker state; rename retains
identity. Preparing Research is a separate confirmed authority operation, never
an ambient home-directory fallback. Lost responses create at most one entity.
Git attachment and environment membership are not organization-container moves.
Cross-container moves/archive remain later explicit lifecycle contracts, not
required to create or use this portfolio. **Delivery:** R0/R1/R2; DF-01, DF-03.

## PF-03 — Drive Projects from one main conversation

**As a user**, I want one global conversation, optional scoped coordinator chats,
multiple ordinary conversations directly in a Workspace, and one persistent main
conversation per Project, without being forced to create a Project to talk.

**Journey:** in an empty Workspace create two ordinary conversations without a
coordinator, Project, repository or Execution Environment → discuss different
Workspace topics → reconnect and reopen each exact history → independently ask
global Maia about Studio work → open Studio/Website → request a bounded
implementation and review → leave and reopen the conversations.

**Pass:** coordinator creation is idempotent and scope-bound. Existing main chats
are reused after reconnect; there is no extra default worker chat. Optional
Workspace model activations are not mandatory routing hops, but their ownership
boundary remains enforced. Maia discovers authorized Workspaces and permitted
summaries; each Workspace discovers only its own Projects; each Project has no
sibling awareness. Cross-scope work uses parent-mediated delegation with explicit
content permission, not the human's broader portfolio grant or direct peer bridges.
Coordinator history, proposals and results persist under distinct owners. Private
worker details are available only to the exact granted reader, never inherited. Turning coordinators off leaves manual operations
available; it does not delete history or silently reassign ownership.
Ordinary Workspace Sessions have distinct IDs/histories even with the same Agent
definition; canonical-home uniqueness does not merge them. Metadata creation has
no provider/worker/filesystem effect. Explicitly admitted conversation activation
uses the actual Workspace owner without borrowing Project configuration or
coordinator grants. Reopening history does not resume execution or restore an
archived Session. Navigation, Project creation and separately authorized Project
delegation leave its owner unchanged. Stop/revoke one Session without disturbing
another. Same-owner private history/provider context is not implicitly shared;
Workspace knowledge follows its own grants and learning policy. Current
Project-only contracts stay valid and unsupported Workspace combinations fail
closed under the [Session ownership contract](../reference/contracts.md#ordinary-workspace-session-ownership).
**Delivery:** R3; DF-04, DF-05, DF-09, DF-22; WP-20/21 interaction acceptance.

## PF-04 — Inspect, steer and cancel individual workers

**As a user**, I want to open any worker, understand what it is doing, change its
instruction, and return to the main conversation without conflicting commands.

**Journey:** coordinator delegates implementation/review → open reviewer → send
an exact instruction → coordinator also sends an instruction → inspect ordering
and acknowledgements → cancel reviewer → return to main chat.

**Pass:** Node persists one ordered instruction stream with actor/source, message,
Session/activation and revision. Accepted/delivered/applied are distinguished;
unsupported steering is denied, not silently queued as applied. Stale instructions
cannot reach a replacement incarnation. Cancellation remains requested/unknown
until observed; no coordinator retries cancelled work without new authorization.
Main chat consolidates evidenced results and links worker history, including
failure. **Delivery:** R3; DF-04, DF-05, DF-10.

## PF-05 — Choose local or remote execution

**As a user**, I want local work for my local environment and server capacity for
longer work, within the same Project.

**Journey:** prepare Website environments → place a worker locally and another on
Build A → inspect exact placement → use an admitted policy to choose among a
bounded eligible set for a third worker.

**Pass:** no implicit file replication, backend substitution, SSH authority or
provider-secret copying. Placement records environment/provenance, profile,
capability revision, reservation and lease. Ineligible hosts return a reason;
queueing is not running. Read-only workers cannot write or run shell. Record separate read-only and
coding outcomes: coding passes only with the named host's qualified containment
adapter, locally and remotely. Agent/Project/Routine/voice/peer work cannot use
the unsandboxed `local-operator-workspace` escape hatch. A worktree is not a sandbox.
**Delivery:** R2/R6; DF-03, DF-08.

## PF-06 — Reuse knowledge without leaking or fossilizing it

**As a user**, I want the coordinator to learn my Project/Workspace processes
from normal requests, corrections and completed work, automatically maintaining
knowledge, memory and reusable Skills so I do not repeatedly explain myself.
I can inspect, correct and stop what Maia learns.

**Journey:** confirm bounded Project learning → explain a release process in the
coordinator chat → correct its checklist → complete evidenced work → observe an
automatically updated KB entry, memory and learned Skill without "save this" →
start a later worker that uses the relevant Skill → inspect exact sources and
versions → explicitly promote a reusable version to the Workspace → correct,
revoke or forget material and check affected workers.

**Pass:** ordinary eligible learning and reuse are automatic within the admitted
policy, not a manual-only library or proposal inbox. Project privacy is the
default; Workspace reuse requires authorized reads and exact confirmed promotion.
Node records provenance/version/digest, owner, trust, policy and retention; an
inference is labelled, not promoted to a fact. Retrieval manifests explain
selection and omissions; bounded KB/memory projections and Skill loads bind exact
admitted revisions. A worker's human-admitted scoped learned-Skill class determines
eligibility without per-item configuration edits; ungranted workers cannot index
or load learned Skills. Generated text cannot authorize deploys, add tools, widen
learning policy or rewrite repository/user-authored Skills or configuration.
Corrections and revocation invalidate dependent memory, Skills and indexes/caches;
conflicting decisions require resolution. Forgetting prevents stale replay from
resurrecting material and documents audit/export limits. Pausing learning blocks
late writes but is distinct from disabling existing retrieval. Unsent/private
content and raw voice are excluded; model export needs its own consent. Manual
CLI/API/SDK stays usable with learning disabled. See the
[learning contract](../maia-agent/coordinator-learning.md).
**Delivery:** R4; DF-06.

## PF-07 — Review and finish multi-repository work

**As a user**, I want to change Website's API and web repositories together,
review tests and conflicts, and merge or export only what I approve.

**Journey:** set a bounded migration goal → isolated workers edit both fixture
repos → inspect diffs and exact test evidence → introduce an overlapping change
→ resolve conflict → approve integration/export in dependency order.

**Pass:** Node binds each artifact and test result to repo/ref/content/attempt.
Later edits invalidate earlier checks. Report missing tests or incompatible
results, not a fabricated green summary. Merge/push/export have their own exact
preview/receipts; external unknown effects reconcile before retry. A human can
reject one result while retaining others. CLI can inspect/review without a brain.
Private hosting/PR checks require separately approved provider credentials;
local Git integration is the default deterministic path.
**Delivery:** R5; DF-07.

## PF-08 — Add, drain and recover servers

**As a user**, I want to add Build B, stop giving work to Build A and safely move
supported work without duplicated execution.

**Journey:** authorized owner enrolls Build B → inspect zero-environment inventory
→ prepare destination → preview drain/handoff → interrupt network → reconnect.

**Pass:** enrollment/rotation/revocation uses exact machine identity, never a user
login or tailnet membership alone. Drain stops new placements; existing work is
handled as previewed. Destination cannot start until provenance and source/effect
safety pass. Expired assignments enforce bounded local stopping on qualified
hosts; missing heartbeats alone do not prove cleanup. Unknown side effects block
unsafe replay. **Delivery:** R6; DF-08, DF-10.

## PF-09 — Ask by voice about all my work

**As a user**, I want to say “What needs my attention across Studio and Personal?”
and receive a concise, truthful answer without manually visiting every Project.

**Journey:** explicitly start voice → ask → hear summary → open a named item →
ask for detail → stop listening.

**Pass:** speech uses the same authorized reads as CLI, reports stale/partial
coverage, and offers bounded continuation rather than claiming unseen work is
clear. Hidden Projects are not spoken. Reading status starts no workers or new
coordinator loop. Voice may be unavailable while text/CLI remain usable. The
synthetic transcript tests run before approved live audio; they do not qualify
recognition quality. **Delivery:** R7-V0; DF-11, DF-13.

## PF-10 — Control several Projects by voice safely

**As a user**, I want to say “Start reviews for Studio Website and Design system
on Build B,” review exactly what will happen, and confirm each required operation
without retyping instructions.

**Journey:** resolve two exact Projects → validate server readiness → show bounded
proposal with effects/budgets/exclusions → trusted confirmation → inspect each
operation receipt and actual worker progress.

**Pass:** one proof binds one registered operation ID, normalized input and its
supported frozen target set. Different operations require separate proofs and
confirmations, not a shared composition proof. Natural language never becomes an
`all` target. Proposal targets are frozen; changed membership, policy, Project revision or server readiness requires
revalidation/re-preview as the operation contract specifies. A spoken “yes” or a
model tool call cannot consume a human-only proof. One failed target is not
reported as global success; retries reuse original identities. No implicit atomic
cross-Project mutation or unbounded mutation pagination is introduced.
**Delivery:** R7-V1 plus R3/R6 as targeted; DF-11, DF-12.

## PF-11 — Correct an ambiguous spoken target

**As a user**, I want “No, Personal Website, not Studio Website” to correct Maia
before anything goes to the wrong Project.

**Journey:** say “Stop Website's worker” with two matching Projects → clarify →
preview → correct target before confirmation → attempt stale confirmation.

**Pass:** no mutation while ambiguous. Candidate labels are authorized and exact;
prior conversational references expire with relevant revision/context changes.
Transcript correction invalidates derived intent/preview; stale confirmation
fails. Switching a visible panel does not retroactively retarget a spoken
proposal. False recognition and document/worker-output prompt injection cannot
supply consent. **Delivery:** R7; DF-11, DF-12, DF-13.

## PF-12 — Stop speech, stop capture, or cancel work distinctly

**As a user**, I want immediate control over listening/playback and a clear way to
cancel a worker without accidentally cancelling other Projects.

**Journey:** interrupt spoken output → stop microphone → separately request cancel
for an exact worker → disconnect while cancellation is pending → reconcile.

**Pass:** playback/capture stop does not kill workers; worker cancellation does
not depend on Jev/LLM inference once the exact authorized control is selected.
UI/keyboard safety controls remain available during model outage. Show whether
cancellation is accepted, acknowledged, settled or unknown. Closing Desktop ends
client-owned audio only; durable remote work follows Node lifecycle policy.
**Delivery:** R7; DF-10, DF-12, DF-13.

## PF-13 — Reconnect or change clients without losing scope

**As a user**, I want to reconnect after closing Desktop and continue the same
Project/worker history while another authorized client operates elsewhere.

**Journey:** client A opens Studio/Website, client B Personal/Research → each
creates a draft/proposal → disconnect A → B changes its selection → reconnect A.

**Pass:** Node-owned per-client context prevents global focus races. Original
Session IDs and pending command identities survive; cursor gaps cause resnapshot.
No tokens/proofs in browser storage or diagnostic capture. Narrowed permissions
remove cached content; denied links reveal no hidden names. Native mobile needs
its own pairing/secure-storage qualification before this becomes a mobile claim.
**Delivery:** R1/R3/R9; DF-02, DF-09.

## PF-14 — Keep control during failures and budget exhaustion

**As a user**, I want to know what is actually happening when a server, provider
or Control Node fails, without losing control of unrelated Projects.

**Journey:** exhaust one worker's reservation → lose Build A → lose/recover Control
using an approved disposable backup → inspect unknown effects and reconcile.

**Pass:** budget exhaustion denies further relevant admission, not reads or local
stop controls. Provider usage unavailable means unknown, not zero. No automatic
failover or replay of completed effects; stale epoch writers cannot commit after
recovery. Work on a sleeping Control host is not described as continuously
available. **Delivery:** R2/R6/R9; DF-08, DF-10, DF-15.

## PF-15 — Get one actionable inbox

**As a user**, I want approvals, failures, unknown outcomes, ready-to-review outputs
and budget warnings in one inbox, with a reason each item needs my attention.

**Journey:** create one of each state across both Workspaces → filter/open exact
item → resolve or acknowledge it → reconnect and inspect remaining items.

**Pass:** items derive from Node evidence with freshness and exact target; no
competing lifecycle store. Acknowledging a notification does not approve an
operation or mark work complete. Duplicated/replayed events do not multiply
items. Stale links and revoked items fail safely. Jev ranking cannot hide a
mandatory confirmation, failure or unknown outcome.
**Delivery:** R8/R9; DF-14, DF-09.

## PF-16 — Ask for bounded recurring follow-up

**As a user**, I want “Check Website CI each morning and tell me what failed” or
“Investigate this Project's failed CI events” without uncontrolled background work.

**Journey:** preview exact routine/connector/event scope, deadline, cadence,
concurrency, spend and permitted effects → confirm → inject an event/run tick →
review finding in inbox → disable/revoke → replay the event.

**Pass:** schedule and event triggers compose existing routine/operation owners;
external data cannot grant mutation rights. Duplicate events create at most one
admitted activation per dedupe policy. Define missed-tick and restart behavior
explicitly, avoid retry storms, and reconcile uncertain effects before retry.
Revocation blocks new work; disabled routines do not silently resume. GitHub/Slack
are examples of future reviewed connectors, not installed capabilities. Inert
Automations demos are not passing evidence. **Delivery:** R8; DF-14.

## PF-17 — Change the brain without losing control

**As a user**, I want to disable Jev/coordinators/voice or later use an authorized
external brain while retaining the same Projects, work and history.

**Journey:** perform manual operations with no brain credentials → enable an
explicit test coordinator/evaluator → hand back control → compare identities.

**Pass:** no hidden evaluation/voice/coordinator calls in manual mode, no duplicate
worker or ownership theft, no silent fallback to a paid model. Evaluator outage,
malformed output and stale results block affected AI decisions while leaving manual
reads, explicit controls, resource views and reconciliation available. No automatic
coordinator fallback is implied; already-admitted worker lifetime remains Node-owned.
External-brain integration is deferred until its scoped client passes the same
fixture corpus; no other worker backend is implied.
**Delivery:** manual invariant throughout, optimization R10; DF-04, DF-17.

## PF-18 — Text by default, voice in every conversation

**As a user**, I want to type in any conversation by default, mostly use voice
when convenient, and switch between them without losing scope, history or control.

**Journey:** open a global chat, optional Workspace coordinator, Project main,
worker and ordinary Session in turn → send text → start voice for that exact
Session → edit dictated text or submit a spoken instruction → continue typing →
lose voice service → continue with text in the same Session.

**Pass:** every eligible Session exposes both modes with honest capability status.
Voice in a worker goes to that worker, not an implicit global coordinator. No
second chat/history is created by switching modes. Mic starts off and capture
requires explicit action. Changing target during a partial turn stops/invalidates
or explicitly rebinds capture; late callbacks cannot reach the new Session.
Concurrent typed send and voice finalization use the same target-bound turn key:
identical actor/Session/normalized payload replays one receipt; a changed payload
conflicts without a second instruction/start. A later correction is an explicitly
new instruction. Drafts, pending confirmations and history keep exact identity.
Unsubmitted dictation/text stays in target-bound client memory, not Node history,
disk, logs or worker/evaluator exports. Explicitly consented speech-provider
processing does not grant other export or passive transcript retention.
Deliberately submitted messages follow Session retention. Audio denied, timeout,
budget exhaustion and transport loss close owned media while keyboard/CLI and
in-memory drafts remain usable; a renderer crash may lose unsent drafts and must
report it. Recover submitted messages/receipts from Node, not hidden draft storage.
Trusted confirmations work identically in both modes; text is no bypass either.
**Delivery:** R3/R7/R9; DF-04, DF-09, DF-11–DF-13, DF-18.

## PF-19 — Replace my daily Pi harness without losing capabilities

**As a user**, I want `maia agent` to cover the workflows I use in `.pi/agent`,
including agent supervision, tools, context, prompts, Skills, memory and terminal
interaction, so I do not keep two competing work systems.

**Journey:** inspect the source feature/action manifest → review equivalents and
missing/changed behavior → admit resources/provider setup → perform a full workday
in an isolated Maia profile → open the same managed work in Desktop → explicitly
approve cutover or retain Pi until blockers are resolved.

**Pass:** every required source action is mapped and tested, not just every
extension directory copied. Official Pi primitives and existing Maia ports are
reused. Node/Swarm owns managed state, tool grants, independent review, processes,
services and scheduling; no live Pi runtime state or credentials are imported.
Local unmanaged history is honestly distinct from managed Sessions. User confirms
any scope reduction; unsafe legacy shortcuts stay denied, not silently considered
parity. Old Pi is unchanged and can remain the launcher until user-approved
cutover. Rollback never duplicates active work or overwrites newer Node state.
**Delivery:** R11/AG0–AG5; DF-19 and affected existing suites.

## PF-20 — Drive dozens of Workspaces from one conversation

**As a user**, I want one Desktop conversation to summarize and control my
portfolio of dozens of Workspaces and Projects without opening a chat per Project
or paying for an idle coordinator in each one.

**Journey:** populate 24 Workspaces/96 Projects and 1,000 retained Sessions → run
24 bounded activations across laptop, VPS and servers → ask by voice what needs
attention → clarify duplicate names → open one worker → steer by text → return
and preview a small exact cross-Project action set.

**Pass:** one aggregate authorized feed with bounded detail retrieval and dormant
inactive coordinators; pagination/coverage visible, no global prompt dump or model
call per Project/render. Voice summaries do not claim unseen work is healthy;
mutations never expand an unbounded “all.” UI response, event delivery, memory,
spools and speech latency are measured against declared budgets under 1x/2x/fault
fixtures. Restricted clients see no hidden counts/names. No duplicate work under
rapid cross-mode switches or lost acknowledgements. This is a qualification
workload, not a production scale promise or authorization for paid activation.
**Delivery:** R1/R6/R7/R9/R11; DF-20 plus DF-02/08/11/12/18.

## PF-21 — Fully manage laptop and VPS workers from Desktop

**As a user**, I want the full Desktop app—not just a dashboard—to manage workers
on my own computer, master VPS and other servers from the same interface.

**Journey:** pair Desktop to the master VPS → separately enroll the laptop's
execution supervisor → prepare exact environments → place/manage work on each
host → open worker chats and review/confirm results by text/voice → close/reopen
Desktop → sleep the laptop or lose VPS connectivity → inspect and recover.

**Pass:** VPS Node is the sole durable authority; Desktop has user/device grants,
laptop supervisor a different machine grant. UI controls use public SDK, not SSH,
local SQLite or worker pipes. Closing Desktop stops client audio, not remote work;
laptop sleep makes its local capacity stale, not magically running. VPS outage
shows unknown/stale and obeys finite leases; no automatic second local Control
Node. Local private files/credentials are not uploaded without explicit export
policy. Linux VPS secrets, containment, service ownership, backup/update/recovery
and the laptop OS adapter are independently qualified before “fully working.”
**Delivery:** R6/R9/R11; DF-21 plus DF-03/08/10/13/15/18.

## PF-22 — Isolated coordinator ownership

**As a user**, I want Maia, Studio/Personal and each Project to have separate brains
and ownership, with no sideways discovery or shared private context.

**Journey:** use global Maia → delegate within Studio → Website and Design system
perform separately admitted work → consolidate permitted results → switch the human
client to Personal/Website → resume Studio/Website without leaking either scope.

**Pass:** Maia receives its authorized Workspace directory/summaries, not an
unrestricted Project catalog; Studio knows only its own Project directory;
Studio/Website cannot discover Design system or Personal/Website. Worker discovery
is assignment-granted. Human navigation and system-service rights do not widen any
brain. Separate identities, histories, memory/indexes, tools, provider contexts,
budgets, caches and resources survive restart and revocation. Parent owns the
request; recipient owns accepted execution. Disclosure requires explicit rights,
with protected full lineage and no hidden sibling IDs in recipient projections.
Model dormancy is not removal of the ownership boundary. Multiple ordinary
Workspace Sessions must work without a Project or coordinator while retaining
Session-private history/context and independently checked grants; Workspace
membership alone is not access to another Session. No full-isolation claim
without qualified runtime containment and denial tests. See the
[ownership contract](../maia-swarm/architecture.md#coordinator-ownership-and-visibility).
**Delivery:** R1/R3/R4 with R2/R6 for code containment; DF-22 plus DF-03/05/06/08.

## PF-23 — Call the shared evaluation primitive

**As a user or authorized Agent**, I want the same bounded evaluation capability
available through Maia, on any permitted subject, without a new backend for each
kind of judgment.

**Journey:** evaluate supplied synthetic state through CLI/SDK using Choice, Score
and Boolean questions → a granted Project coordinator calls the same service while
execution-worker evaluation calls are denied → batch independent questions → retrieve new authorized evidence for
one dependent follow-up → inspect typed results and minimal provenance.

**Pass:** protocol/SDK/Node/CLI/agent contracts agree; Node owns scope, export grants,
budgets, validation and receipts. Agent-authored questions stay within the caller's
rights. Primitive meaning, unknown usage, provider-specific uncertainty and full
result validation are preserved. Retries reconcile identities; unknown provider
outcomes never become free automatic retries. Disabling Jev makes zero provider
calls and leaves ordinary controls usable. Self-assessment is advisory, not an
independent reviewer or execution proof. Frozen `eval.run` experiments keep their
separate contract. Live quality/cost/latency claims require approved observations.
**Delivery:** R10a; DF-23 and DF-04/17.

## PF-24 — Navigate an authoritative graph with optional semantic help

**As a user**, I want to ask which Project or work needs attention and see the
right existing UI, while knowing what is fact versus a model suggestion.

**Journey:** "show Studio Website's blocked work" → resolve exact target → inspect
its authorized graph/task view → request a comparison → pin a view and navigate
elsewhere before a delayed classifier response → disable Jev and continue.

**Pass:** Node produces bounded graph facts, ownership/dependencies, revisions and
coverage; the model selects/scales relevance only among visible candidates and
admitted components. Suggested semantic links are distinct from recorded facts.
Missing entities/state stay unknown. Explicit navigation may change focus; ambiguity
asks, background advice does not steal focus and delayed results cannot replace a
newer selection or clear drafts. Mandatory failures/approvals remain visible.
Neither focus nor a graph edge grants authority. Voice uses the same target policy,
with no cross-Project context carryover. Ordinary rendering has a deterministic
fallback and no generated code or second graph store.
**Delivery:** R1/R7/R9/R10b; DF-24 plus DF-02/09/11/17/18.

## PF-25 — Unambiguous Workspace and Execution Environment names

**Outcome:** Workspace always means the organizational parent of Projects; I can
inspect where a worker executes without confusing its environment, host or
permissions with my organizational scope.

**Journey:** inspect Studio → Website → a worker's checkout/worktree or admitted
private directory, Execution Node and Execution Profile → upgrade a disposable
old-contract profile → read existing work and reconcile an outstanding command
through the supported compatibility path.

**Pass:** new product labels use Workspace, Project, Execution Environment,
Execution Node and Execution Profile. Current `container.*` and execution
`workspace.*` contracts remain labelled as compatibility names until a versioned
migration qualifies organizational `workspace.*` and execution `environment.*`.
No old request silently changes target kind; mismatched versions and wrong-kind
IDs fail closed. IDs, relationships, history, events, receipts and original
confirmation/retry bindings survive unchanged. Navigation never selects execution
implicitly; renaming adds no authority, filesystem effects or containment claim.
Unsupported migration has an explicit refusal/recovery path. Historical source
and receipt labels remain truthful, not rewritten to pretend the new APIs existed.
**Delivery:** R1b; DF-25 plus affected existing metadata/Session/placement suites.

## PF-26 — Inspect a command's schema without running it

**As a user or integrator**, I want `--schema` on the resource command itself so I
can inspect its JSON output or construct valid input without runtime targets,
credentials, a running Node or a separate contract-command workflow.

**Journey:** in an isolated offline installation inspect a registered list/read
command with `--schema` and `--schema=output` → inspect a mutation with
`--schema=input` without IDs or stdin → consume the same generated definitions
through SDK or an admitted tool projection → try an unavailable schema.

**Pass:** default and explicit output modes return the same full ordinary-command
JSON success/error schema; input describes normalized operation parameters, not
CLI syntax or auth headers. Success stdout contains only one versioned schema
with bundled references; redundant `--json` adds no envelope. No runtime argument
resolution, stdin consumption, credential/profile loading, Node connection/start,
provider/plugin execution, confirmations or other effects occur. Invalid values,
extra runtime/streaming options, missing schemas and output-bound failures return
bounded errors without fallback or partial stdout. Existing command names,
output shapes, passthrough boundaries and runtime authorization remain unchanged.
Static schema presence is not runtime/tool availability, permission or release
qualification. See the [owning rules](../reference/contracts.md#schema-only-inspection).
**Delivery:** R1 schema-only foundation; DF-26 and existing CLI help/argument,
protocol/SDK parity and built-artifact regression tests.

## PF-27 — Personal Maia and fully catalog-driven UI

**As a user**, I want one personal Maia coordinator and a consistent, adaptive
json-render interface across Desktop and mobile, especially when using voice,
without another brain/history per device or a second legacy dashboard.

**Journey:** open the same user-level Maia Session on Desktop and mobile -> ask
what needs attention in Studio -> see bounded evidence-backed cards and hear a
short matching summary -> compare workers -> open an exact inspector -> propose
an action through trusted confirmation -> disable Jev and finish through text.

**Pass:** all product-view composition uses the versioned shared catalog, including
deterministic shells and registered trusted/specialized components. Only declared
platform bootstrap and minimal renderer recovery stay outside it. Node supplies
validated specs through SDK, separate from authoritative data/events; no generated
code or parallel backend. Jev selects/scores authorized candidates and deterministic
code assembles views. Facts, permission and receipts never come from model props.
Exact/manual requests and provider-down use deterministic views. Browsing does not
retarget a conversation; an explicit Session switch fences delayed speech/specs.
Client controls cannot self-confirm or widen grants. Effect owns all resourceful
boundaries, schema/catalog parity is mechanical and current namespace meanings
remain unchanged. Missing user-owner, history, worker or graph APIs stay unavailable
rather than being faked by the renderer. See the
[presentation runtime contract](./presentation-runtime.md).
**Delivery:** R1/R3/R7/R9a/R10a/R10b; DF-27 plus DF-18/22/24.

## PF-28 — Independent UI engines and healthy multi-client performance

**As a user**, I want several clients connected to the same Maia without one
client's focus, slowness, crashes or heavy UI requests disturbing another client
or stopping admitted coordinator/worker work.

**Journey:** compare workers on Desktop while mobile stays on its inbox -> speak
"this worker" from Desktop -> attach more clients -> stall/flood one -> crash a
renderer and a presentation worker -> continue work on healthy clients -> reopen
and reconcile the original receipts -> disable evaluation and continue manually.

**Pass:** shared history/truth does not mean shared mutable views, microphones or
drafts. Exact view generations, policy and resource revisions fence proposals and
voice targets. Node and workers have independent process/resource ownership;
client disconnect releases subscriptions/media, never accepted durable work.
Per-view/client/principal/global quotas, fair service, control reserves, bounded
queues and saturation/reset prevent backpressure or unbounded cost. Shared result
reuse is authorization-safe; one consumer cannot cancel another's admitted work.
At least 8 admitted clients and 2x-ceiling overload attempts meet DF-28's existing
absolute latency bounds and at most 10% matched-baseline healthy-path p95 increase.
This is a measured profile-specific target, not an absolute zero-contention or
shared-host-failure promise. Node loss obeys finite leases/fencing and never creates
a replacement authority. No independent-lifetime claim without fault evidence.
**Delivery:** R1/R9a/R10a/R10b and applicable R2/R6 profiles; DF-28 plus DF-02/09/10/20.

## PF-29 — Route parallel work and give useful, selective feedback

**As a user**, I want Maia, Workspace and Project coordinators to behave consistently:
understand the current request, dispatch independent work promptly, explain what
actually started, and interrupt me only when useful.

**Journey:** use Desktop to ask for two independent checks and a summary that needs
both results, with a shared "do not deploy" constraint → see actual queued/dispatched
states before the slow branch finishes → continue on mobile with separate focus →
receive each available result without waiting for unrelated work → let an eligible
coordinator propose a bounded follow-up → receive a grouped summary or quiet visual
update → lose Jev/LLM availability and use exact manual controls to inspect/recover.

**Pass:** one scoped coordinator implementation uses LLM + Jev; ownership, grants,
context and budgets differ by instance. Workers are LLM-only with central context/
model setup. Plans are data over admitted primitives, not executable routers or new
permissions. Named dependencies alone join; separate human/task/event/feedback lanes
retain original request/branch lineage. Node-owned Session context facts and expiring
semantic annotations remain distinct; ephemeral device focus cannot widen access or
retarget work. Work and attention queues reuse the journal with finite fairness,
backpressure, deadlines and restart reconciliation. Evidence-backed acknowledgement
never means completion. Event/time/context-driven feedback preserves mandatory
visibility, bounded deferral and owed answers without broadcasting speech or stealing
focus. AI outages are explicit, with no hidden fallback spending; manual control,
receipts and already-admitted lifecycle tracking continue. Queue capacity and semantic
quality are measured separately, not inferred from an API quota or mocked result.

**Delivery:** R1/R3/R4/R7/R8/R9a/R10 as applicable; DF-29 and component DF-04/17/23/24/27/28.
The smallest CLI-only read/dispatch slice does not wait for full UI migration.

## Completion rule

A story passes only for its declared capability/platform and current artifact.
Record suite evidence, acceptance denials and independent review. Removing
completed work from the roadmap never removes its regression tests. Refer to
[Workspace interaction details](./workspace-project-stories.md) for bounded
navigation, accessible dialogs and CRUD failure cases; those details use the
organization-container semantics above, not execution membership shortcuts.
