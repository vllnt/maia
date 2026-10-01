# Portfolio control — user stories

Status: **Planned** acceptance specification for slices R0–R11 in the
[roadmap](../../ROADMAP.md#ready-to-develop-sequence); no story passes yet. The
stories reuse **source candidates**: the `container.*` and Project create/rename
operations (CLI help: `source_implemented_candidate`) and a read-only Workspace →
Project → Session browser in the client. Each story gives the goal and pass
criteria; its [DF suites](./portfolio-dogfood.md) hold the test steps.

## Shared model

- **Workspace** is the organizational scope that groups Projects (current
  `container.*`, `container_*`). **Execution Environment** is a checkout,
  worktree or admitted private directory (current execution `workspace.*`,
  `workspace_*`); **Execution Node** is its host and **Execution Profile** its
  permission and containment policy. See the
  [naming contract](../reference/contracts.md#workspace-and-execution-environment-naming).
- Projects hold durable work, Sessions hold conversations, and activations and
  assignments bind exact execution resources. Names can collide; IDs cannot.
- In this scenario one Control Node owns durable truth for all Workspaces;
  several Workspaces never require several Control Nodes
  ([decision](../decisions.md#d-002)). Cross-scope work is
  parent-mediated delegation through that Node
  ([decision](../decisions.md#d-005); Maia as
  [coordination hub](../decisions.md#d-001)).
- **Scenario:** **Studio** contains **Website** (web and API repositories) and
  **Design system**; **Personal** contains **Website** (a different identity)
  and **Research** (no repository). The **master VPS** hosts the Control Node and
  optional workers. The Desktop computer runs a separately enrolled execution
  supervisor; **Build A** and **Build B** are enrolled servers. A **restricted
  client** may access only Studio/Website and Build A's authorized assignments.
  All content is synthetic.

## Rules for every story

A story's **Pass** lists only what is specific to it. Every story also requires:

1. **Exact scope.** Node resolves the exact target before any effect; UI focus
   and speech are hints. Context is per client; open commands never retarget.
2. **One path.** Registry operations through the SDK, with built-CLI parity
   before UI or voice. Text is the default and full fallback in every Session;
   voice uses the same target and lifecycle. Unsupported features return a typed
   denial, never fake progress.
3. **Mutations.** Preview → confirmation bound to actor, normalized input,
   target set, revisions and expiry → idempotent commit → receipt. Retries reuse
   the original identity. Results are reported per target; no `all` target,
   hidden global mutation or distributed transaction.
4. **Truthful state.** Accepted, queued, running, waiting, stopped, failed,
   stale, unknown and completed stay distinct; no model invents state; unknown
   is not retry-safe.
5. **Authority.** Grants, policy, containment, retention and budgets hold. Read,
   download, provider export, execution and sharing are separate capabilities. A
   restricted client never sees hidden names, counts, cursors, paths or content.
6. **No brain required.** Manual controls work with Jev, coordinators and voice
   disabled.
7. **Evidence.** Happy, denied, expired, stale, duplicate, interrupted and
   unsupported paths are tested; rendered accessibility evidence supplements API
   tests; screenshots or model summaries never pass alone. A story passes only
   for its declared capability, platform and current artifact, with independent
   review. Finished slices keep their regression tests.

[Workspace interaction details](./workspace-project-stories.md) (WP-xx) add
navigation, dialog and CRUD failure cases.

## PF-01 — See my whole portfolio

**As a user**, I want to see what needs attention across Studio and Personal
without opening every Project or worker.

**Pass:** bounded, paginated snapshots show work counts, placement, known usage,
freshness, coverage and pending approvals. The two Website Projects stay
distinct. Viewing never retargets work, clears drafts or wakes a coordinator.
Empty, denied and disconnected look different.
**Delivery:** R1/R9; DF-01, DF-02, DF-09.

## PF-02 — Organize and prepare work

**As a user**, I want to create or rename Workspaces and Projects, including
Research with no repository, without losing history or files.

**Pass:** metadata changes touch no filesystem or worker; rename keeps identity;
a lost response creates at most one entity. Preparing Research's directory is a
separate confirmed operation, never an ambient home-directory fallback. Git
attachment is not a Workspace move; moving and archiving are later contracts.
**Delivery:** R0/R1/R2; DF-01, DF-03.

## PF-03 — Drive Projects from one main conversation

**As a user**, I want one global conversation, optional scoped coordinator
chats, several ordinary conversations directly in a Workspace and one main
conversation per Project, without creating a Project just to talk.

**Pass:** coordinator creation is idempotent; main chats are reused after
reconnect, with no extra default worker chat. An optional Workspace model is not
a mandatory hop, but its ownership boundary holds. Maia discovers authorized
Workspaces, a Workspace only its Projects, a Project no siblings. Ordinary
Workspace Sessions work in an empty Workspace, keep distinct IDs and histories,
cause no provider, worker or filesystem effect when created, and keep their
owner when a Project is created or delegated to
([Session ownership contract](../reference/contracts.md#ordinary-workspace-session-ownership)).
Turning coordinators off keeps manual control and history.
**Delivery:** R3; DF-04, DF-05, DF-09, DF-22; WP-20/21.

## PF-04 — Inspect, steer and cancel individual workers

**As a user**, I want to open any worker, see what it is doing, change its
instruction and return to the main conversation without conflicting commands.

**Pass:** Node keeps one ordered instruction stream per worker, with actor,
source and revision. Accepted, delivered and applied are distinct; unsupported
steering is denied; stale instructions never reach a replacement incarnation.
Cancellation stays requested or unknown until observed, and no coordinator
retries cancelled work without new authorization. The main chat consolidates
evidenced results, including failures.
**Delivery:** R3; DF-04, DF-05, DF-10.

## PF-05 — Choose local or remote execution

**As a user**, I want local work in my local environment and server capacity for
longer work, in the same Project.

**Pass:** no implicit file copying, backend substitution, SSH authority or
secret copying. Placement records environment, profile, capability revision,
reservation and lease; an ineligible host gives a reason; queued is not running.
Read-only workers cannot write or run a shell. Coding passes only with the
host's qualified containment adapter, recorded separately from read-only.
Agent, Project, Routine, voice and peer work never use the unsandboxed
`local-operator-workspace` [profile](../maia-node/architecture.md#execution-profiles).
A worktree is not a sandbox.
**Delivery:** R2/R6; DF-03, DF-08.

## PF-06 — Reuse knowledge without leaking or fossilizing it

**As a user**, I want the coordinator to learn my processes from normal
requests, corrections and finished work and keep knowledge, memory and Skills up
to date on its own, while I can inspect, correct and stop what it learns.

**Pass:** eligible learning and reuse are automatic within a confirmed policy,
with no "save this" step. Project privacy is the default; Workspace reuse needs
an exact confirmed promotion. Node records provenance, version, owner, policy
and retention, and labels inferences. Only workers with a human-admitted
learned-Skill class load learned Skills. Generated text never authorizes
deploys, adds tools, widens policy or rewrites user-authored Skills. Corrections,
revocation and forgetting invalidate dependent material and block stale replay.
Unsent content and raw voice are never learned. Manual access works with
learning off. Owner: the
[learning contract](../maia-agent/coordinator-learning.md).
**Delivery:** R4; DF-06.

## PF-07 — Review and finish multi-repository work

**As a user**, I want to change Website's API and web repositories together,
review tests and conflicts, and merge or export only what I approve.

**Pass:** every artifact and test result binds to repository, ref, content and
attempt; later edits invalidate earlier checks. Missing tests are reported,
never a made-up green summary. Merge, push and export each have their own
preview and receipt. A human can reject one result and keep others. Local Git is
the default; hosting and PR checks need separately approved credentials.
**Delivery:** R5; DF-07.

## PF-08 — Add, drain and recover servers

**As a user**, I want to add Build B, stop giving work to Build A and move
supported work safely without running it twice.

**Pass:** enrollment, rotation and revocation use exact machine identity, never
a user login or tailnet membership. Drain stops new placements; existing work
follows the preview. A destination starts only after provenance and
effect-safety checks. Expired assignments stop locally on qualified hosts;
missing heartbeats do not prove cleanup; unknown side effects block replay.
**Delivery:** R6; DF-08, DF-10.

## PF-09 — Ask by voice about all my work

**As a user**, I want to ask "What needs my attention across Studio and
Personal?" and get a short, truthful answer.

**Pass:** speech uses the CLI's authorized reads, reports stale or partial
coverage and never claims unseen work is fine. Hidden Projects are never spoken.
Reading starts no worker or coordinator loop. Synthetic transcript tests come
before approved live audio and do not qualify recognition.
**Delivery:** R7-V0; DF-11, DF-13.

## PF-10 — Control several Projects by voice safely

**As a user**, I want to say "Start reviews for Studio Website and Design system
on Build B", review exactly what will happen and confirm without retyping.

**Pass:** one proof binds one operation ID, normalized input and frozen target
set; each operation needs its own confirmation. Changed membership, policy,
revision or readiness forces a new preview. A spoken "yes" or a model tool call
never consumes a human-only proof. One failed target is never reported as
overall success.
**Delivery:** R7-V1 plus R3/R6 as targeted; DF-11, DF-12.

## PF-11 — Correct an ambiguous spoken target

**As a user**, I want "No, Personal Website, not Studio Website" to correct Maia
before anything reaches the wrong Project.

**Pass:** nothing changes while the target is ambiguous. A correction
invalidates the derived intent and preview; a stale confirmation fails. Earlier
references expire with revision or context changes. A visible panel switch never
retargets a spoken proposal. Misrecognition and prompt injection never supply
consent.
**Delivery:** R7; DF-11, DF-12, DF-13.

## PF-12 — Stop speech, stop capture, or cancel work distinctly

**As a user**, I want immediate control over listening and playback, and a
separate way to cancel one worker without touching other Projects.

**Pass:** stopping playback or capture never kills workers; cancelling a
selected worker never waits for Jev or an LLM. Cancellation shows accepted,
acknowledged, settled or unknown. Closing Desktop ends client-owned audio only.
**Delivery:** R7; DF-10, DF-12, DF-13.

## PF-13 — Reconnect or change clients without losing scope

**As a user**, I want to reconnect after closing Desktop and continue the same
Project and worker history while another client works elsewhere.

**Pass:** Node-owned per-client context prevents global focus races. Session IDs
and pending command identities survive; cursor gaps trigger a resnapshot. No
tokens or proofs in browser storage or diagnostics. Narrowed permissions remove
cached content. Native mobile needs its own pairing and secure-storage
qualification.
**Delivery:** R1/R3/R9; DF-02, DF-09.

## PF-14 — Keep control during failures and budget exhaustion

**As a user**, I want to know what is really happening when a server, provider
or the Control Node fails, without losing control of unrelated Projects.

**Pass:** budget exhaustion blocks new admission, not reads or stop controls.
Unavailable usage is unknown, not zero. No automatic failover or replay of
completed effects; stale-epoch writers cannot commit after recovery. A sleeping
Control host is never described as continuously available.
**Delivery:** R2/R6/R9; DF-08, DF-10, DF-15.

## PF-15 — Get one actionable inbox

**As a user**, I want approvals, failures, unknown outcomes, ready outputs and
budget warnings in one inbox, each with its reason.

**Pass:** items derive from Node evidence, with no second lifecycle store.
Acknowledging never approves or completes anything. Replayed events never
duplicate items; stale links fail safely. Ranking never hides a mandatory
confirmation, failure or unknown outcome.
**Delivery:** R8/R9; DF-14, DF-09.

## PF-16 — Ask for bounded recurring follow-up

**As a user**, I want "Check Website CI each morning and tell me what failed"
without uncontrolled background work.

**Pass:** the preview shows scope, deadline, cadence, concurrency, spend and
permitted effects. Schedules and event triggers reuse existing routine and
operation owners; external data never grants mutation rights. Duplicate events
create at most one activation; missed ticks and restarts follow an explicit
policy without retry storms. Revocation blocks new work, and a disabled routine
never resumes on its own. GitHub and Slack are
future connectors; the inert Automations demo is not evidence.
**Delivery:** R8; DF-14.

## PF-17 — Change the brain without losing control

**As a user**, I want to disable Jev, coordinators or voice, or use an
authorized external brain, and keep the same Projects, work and history.

**Pass:** manual mode makes no hidden evaluation, voice or coordinator calls; no
duplicate worker, ownership theft or silent paid fallback. AI failures block
only the affected decisions; admitted worker lifetime stays Node-owned. An
external brain counts as supported only after it passes the same fixture corpus.
**Delivery:** manual invariant throughout, optimization R10; DF-04, DF-17.

## PF-18 — Text by default, voice in every conversation

**As a user**, I want to type in any conversation by default, use voice when
convenient and switch without losing scope, history or control
([decision](../decisions.md#d-051)).

**Pass:** in the global chat, an optional Workspace coordinator, a Project main
chat, a worker and an ordinary Session:

- Both modes work with honest capability status; voice goes to that exact
  Session; switching never creates a second history; the microphone starts off.
- A target change mid-turn stops or rebinds capture; late callbacks never reach
  the new Session.
- Typed send and voice finalization share one turn key: the same payload replays
  one receipt, a changed payload conflicts.
- Unsubmitted text or dictation stays in client memory, never in Node history,
  logs or exports. Speech-provider consent grants no other export.
- Losing audio keeps keyboard, CLI and in-memory drafts working; a renderer crash
  may lose unsent drafts and must say so.
- Trusted confirmation works the same in both modes.

**Delivery:** R3/R7/R9; DF-04, DF-09, DF-11–DF-13, DF-18.

## PF-19 — Replace my daily Pi harness without losing capabilities

**As a user**, I want `maia agent` to cover the workflows I use in `.pi/agent`
so I do not keep two work systems.

**Pass:** every required source action is mapped and tested, not just every
extension directory copied. Node and Swarm own state, grants, processes and
scheduling; no live Pi state or credentials are imported. I confirm any scope
reduction; unsafe shortcuts stay denied. Old Pi stays untouched until I approve
cutover, and rollback never duplicates work. Plan:
[Pi harness migration](../maia-agent/pi-harness-migration.md).
**Delivery:** R11/AG0–AG5; DF-19 and affected suites.

## PF-20 — Drive dozens of Workspaces from one conversation

**As a user**, I want one Desktop conversation to summarize and control dozens
of Workspaces and Projects without a chat or idle coordinator per Project.

**Pass:** with 24 Workspaces, 96 Projects, 1,000 Sessions and 24 activations:
one aggregate authorized feed, bounded detail reads, dormant idle coordinators
and no model call per Project or render. Latency, memory and speech meet declared
budgets at 1x, 2x and fault load. This is a qualification workload, not a
production scale promise or approval for paid activation.
**Delivery:** R1/R6/R7/R9/R11; DF-20 plus DF-02/08/11/12/18.

## PF-21 — Fully manage laptop and VPS workers from Desktop

**As a user**, I want the full Desktop app, not just a dashboard, to manage
workers on my computer, the master VPS and other servers.

**Pass:** the VPS Node is the only durable authority; Desktop holds user and
device grants, the laptop supervisor a separate machine grant. UI controls use
the public SDK, never SSH, local SQLite or worker pipes. Closing Desktop leaves
remote work running; a sleeping laptop shows stale capacity; a VPS outage shows
unknown state and creates no second Control Node. Local private files never
upload without an export policy. Each host profile is qualified before "fully
working".
**Delivery:** R6/R9/R11; DF-21 plus DF-03/08/10/13/15/18.

## PF-22 — Isolated coordinator ownership

**As a user**, I want Maia, Studio, Personal and each Project to have separate
brains and ownership, with no sideways discovery or shared private context.

**Pass:** Maia sees authorized Workspace summaries; Studio only its Projects;
Studio/Website cannot discover Design system or Personal/Website. Human
navigation never widens a brain. Histories, memory, tools, provider contexts,
budgets and caches stay separate across restart and revocation; revoking one
owner leaves the others running. The parent owns the request,
the recipient the accepted work; recipients see no hidden sibling IDs. A dormant
model keeps its boundary. Ordinary Workspace Sessions keep Session-private
history. No full-isolation claim without qualified containment. Owner: the
[ownership contract](../maia-swarm/architecture.md#coordinator-ownership-and-visibility).
**Delivery:** R1/R3/R4 with R2/R6 for code containment; DF-22 plus
DF-03/05/06/08.

## PF-23 — Call the shared evaluation primitive

**As a user or authorized Agent**, I want one bounded evaluation capability
(Choice, Score, Boolean) for any permitted subject, without a backend per kind of
judgment.

**Pass:** protocol, SDK, Node, CLI and agent contracts agree; Node owns scope,
export grants, budgets, validation and receipts. Granted coordinators may call
it; workers may not. Results are fully validated; unknown usage stays unknown;
unknown outcomes never become free retries. Disabled Jev makes zero provider
calls. Self-assessment is never independent review. The frozen Agent and
Routine `eval.run` experiments (planned) keep their own contract. Owner:
[shared semantic evaluation](../maia-node/architecture.md#shared-semantic-evaluation).
**Delivery:** R10a; DF-23 and DF-04/17.

## PF-24 — Navigate an authoritative graph with optional semantic help

**As a user**, I want to ask which work needs attention and see the right view,
knowing what is fact and what is a model suggestion.

**Pass:** Node produces bounded graph facts; the model only ranks visible
candidates. Suggested links stay distinct from recorded facts; missing entities
stay unknown. Only an explicit, current request moves focus; late advice never
replaces a newer selection or clears drafts. Neither focus nor an edge grants
authority. Rendering has a deterministic fallback and no second graph store.
**Delivery:** R1/R7/R9/R10b; DF-24 plus DF-02/09/11/17/18.

## PF-25 — Unambiguous Workspace and Execution Environment names

**Outcome:** Workspace always means the organizational parent of Projects, and I
can see where a worker executes without confusing it with my organization.

**Pass:** new labels use Workspace, Project, Execution Environment, Execution
Node and Execution Profile; `container.*` and execution `workspace.*` stay
labelled compatibility names until the versioned migration qualifies. No old
request changes target kind; wrong versions and wrong-kind IDs fail closed. IDs,
history, receipts and retry bindings survive. Rules: the
[naming contract](../reference/contracts.md#workspace-and-execution-environment-naming).
**Delivery:** R1b; DF-25 plus affected metadata, Session and placement suites.

## PF-26 — Inspect a command's schema without running it

**As a user or integrator**, I want `--schema` on the resource command itself to
see its JSON output or input schema without targets, credentials or a running
Node. `--schema` does not exist yet.

**Pass:** `--schema` and `--schema=output` print the same full success and error
schema; `--schema=input` prints normalized operation parameters. Stdout holds
one versioned, bundled schema. Schema mode has no effects: no stdin, credential,
profile, Node, provider or plugin access. Errors are bounded with no partial
stdout. Existing commands are unchanged. Rules:
[schema-only inspection](../reference/contracts.md#schema-only-inspection).
**Delivery:** R1; DF-26 plus existing CLI and parity tests.

## PF-27 — Personal Maia and fully catalog-driven UI

**As a user**, I want one personal Maia coordinator and one consistent json-render
interface on Desktop and mobile, without a brain or history per device or a
second legacy dashboard.

**Pass:** all product views compose from the versioned shared catalog; only
platform bootstrap and minimal crash recovery stay outside. Node supplies
validated specs through the SDK, separate from data; no generated code. Jev
ranks candidates, deterministic code assembles views, and facts, permissions
and receipts never come from model props. Browsing never retargets a
conversation. Client controls never self-confirm. Missing APIs stay unavailable,
not faked. Owner: the [presentation runtime](./presentation-runtime.md)
([decision](../decisions.md#d-052)).
**Delivery:** R1/R3/R7/R9a/R10a/R10b; DF-27 plus DF-18/22/24.

## PF-28 — Independent UI engines and healthy multi-client performance

**As a user**, I want several clients on the same Maia without one client's
focus, slowness or crash disturbing another or stopping admitted work.

**Pass:** shared history does not mean shared views, microphones or drafts. A
client disconnect releases subscriptions and media, never accepted work. Quotas,
fair service and bounded queues contain noisy clients. At least 8 clients and
2x-ceiling overload meet DF-28's latency bounds with at most a 10% rise in
healthy p95. This is a measured, profile-specific target, not a zero-contention
promise. Node loss never creates a replacement authority.
**Delivery:** R1/R9a/R10a/R10b and applicable R2/R6 profiles; DF-28 plus
DF-02/09/10/20.

## PF-29 — Route parallel work and give useful, selective feedback

**As a user**, I want Maia, Workspace and Project coordinators to behave the
same way: understand the request, dispatch independent work promptly, say what
actually started and interrupt me only when useful.

**Pass:** one coordinator implementation whose instances differ only in
ownership, grants, context and budgets. Plans are data over admitted primitives,
never executable routers or new permissions. Only named dependencies join;
lanes keep request lineage. Device focus never widens access. Queues are bounded
and reconcile after restart; an acknowledgement never means completion.
Feedback keeps mandatory items visible and never steals focus. AI outages are
explicit, with no hidden fallback spending. Owner:
[routing contracts](../reference/contracts.md#routing-context-and-feedback-contracts).
**Delivery:** R1/R3/R4/R7/R8/R9a/R10 as applicable; DF-29 and
DF-04/17/23/24/27/28. The smallest CLI-only read and dispatch slice does not wait
for the UI migration.
