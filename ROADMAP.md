# Roadmap — remaining delivery work

## Outcome and status

**As a user, I replace my daily Pi harness with Maia Agent and use one full
Desktop interface to drive dozens of Workspaces and Projects by voice or text.
I manage workers on my computer, my master VPS and other enrolled servers,
inspect/steer their chats, approve changes and review results. CLI/API/SDK remain
complete alternatives.** The master VPS is the authoritative Control Node in
this deployment; closing Desktop does not lose server-owned work. Missing
connectivity must never look like success. The global Maia coordinator belongs
to the user within that authority; clients share its durable history, not mutable
focus. All product views migrate to the shared json-render catalog, with Jev-backed
adaptive composition and independently bounded UI engines. Renderer/provider faults
and noisy clients must not stop admitted Maia/worker execution or starve healthy
clients; qualification uses explicit measured budgets, not a zero-contention claim.

This is the remaining-work plan, not a list of shipped features. Completed
foundation work is removed from the backlog; reuse it rather than reimplementing
it. Historical scope and preserving migrations are recorded in
[Workspace hierarchy delivery](./docs/clients/workspace-hierarchy-delivery.md);
current component READMEs and the operation registry own source availability.
A tested source candidate is not automatically release-qualified. In particular,
existing Project metadata code needs its outstanding acceptance closed, not a
second implementation. No runtime test is claimed by this documentation update.

- **Next:** bounded work may start after its listed entry conditions.
- **Dependent:** implement after the specified contracts/slices pass.
- **Blocked:** named evidence or authority is missing; denial remains enforced.
- **Later:** not on the first complete portfolio journey's critical path.

The executable acceptance specification is split into
[portfolio user stories](./docs/clients/portfolio-user-stories.md) and
[portfolio dogfood suites](./docs/clients/portfolio-dogfood.md). The suites are
**specified, not yet all implemented or passing**. Each owning slice must add its
runnable tests, commands, fixtures and evidence before claiming completion.

## Scope and non-negotiable boundaries

- **Workspace** exclusively names the organizational scope grouping Projects;
  **Execution Environment** names a checkout, Git worktree or admitted private
  working directory. **Execution Node** is the host; **Execution Profile** is its
  permission/containment policy. None of these labels grants team or execution
  access. Current `container.*`/`container_*` organization and
  `workspace.*`/`workspace_*` execution contracts retain their meaning through
  R1b's versioned transition and required deprecation window.
  Preserve existing IDs, events, receipts, repositories and filesystem identities.
- One Control Node owns durable truth across these Workspaces. In the requested
  deployment it runs on the master VPS, with optional workers on that host.
  Desktop is the full client; its computer runs an enrolled Execution Node for
  local-to-the-user work. Additional servers are enrolled capacity. “Local” is
  labelled relative to the actual host, never guessed from the client location.
  Multiple independent Control Nodes are not required for this pool.
- For v1, the user approved vendor executors as workers: Codex CLI through
  `codex app-server` and Claude Code through the Agent SDK driving the installed
  `claude`, each bound to a named account and contained by the vendor sandbox
  that Maia configures ([decision record](./docs/maia-swarm/external-executors.md)).
  Maia Agent remains the native worker backend for later slices; existing official
  Pi integration is reused behind its narrow adapter. Other installed harnesses
  remain separately reviewed adapters, not ambient discovery or implied new
  dependencies.
- Maia, Workspace and Project coordinators are separate owners/principals with
  isolated history, memory, grants, credentials and activation resources. Maia
  discovers its authorized Workspaces; a Workspace discovers only its own
  Projects; a Project cannot discover siblings. Human portfolio access is not
  inherited by any brain. Cross-scope work uses parent-mediated delegation, not
  lateral peer bridges. Shared kernel code and one trusted Node do not merge
  owners. See the [ownership contract](./docs/maia-swarm/architecture.md#coordinator-ownership-and-visibility).
- CLI/API/SDK must manage every supported control action without Jev, voice, or
  coordinator agents. No coordinator needs to be created/woken for manual work.
  Optional intelligence cannot grant authority or invent completion.
- Every cross-surface slice follows protocol registry → public SDK → Node → built
  CLI → applicable agent/voice/client projection. Use Effect services/layers,
  scoped resources, typed failures and interruption; React only renders.
- Consequential changes preserve preview, trusted confirmation, revisions,
  idempotency and receipts. Spoken “yes” does not replace human-only confirmation.
  “All my Projects” is an authorized paginated read, never an unbounded mutation.
- Text is the default composer in every global, Workspace/Project coordinator,
  worker and ordinary Session. Voice is an optional input/output mode for the same
  exact target, not a separate chat or mandatory global-coordinator hop. Mic is
  off until explicit activation. All supported voice actions have text controls;
  voice/provider/permission failure leaves text available. See PF-18/DF-18.
- Voice and bounded automation are now in the product backlog, superseding their
  deferral in the original hierarchy-only slice. The user additionally selects
  json-render for full product-UI composition and Jev for adaptive presentation.
  R9a must qualify exact official package versions, transitive closure, Effect
  Schema compatibility and platform parity before dependency changes. This docs
  update installs nothing and approves no unrelated dependencies, microphone
  capture, paid calls, credentials, live migrations/restarts, remote-host access
  or deployed services.
- Keep raw audio unretained and transcript persistence opt-in. Artifacts, source
  text, model output and external events are data, not permission or instructions
  to bypass the control plane. Read access does not imply provider-export consent.

## v1: external brain and vendor executors

**Next, user-prioritized.** Claude Code or Codex CLI acts as the brain through the
public CLI and a shipped Skill; Maia Node runs vendor executor Sessions bound to
named accounts. Decisions, spike evidence, account and pool rules are in the
[decision record](./docs/maia-swarm/external-executors.md). Each slice follows
protocol → SDK → Node → CLI and ships only with its own failure-path tests.

**Primary goal, as soon as possible:** from Claude Code (or Codex), drive tens of
Projects and Workspaces and hundreds of Claude Code and Codex workers through
the `maia` plugin: Skills plus MCP talking to the Node, with the desktop app
showing the same Node state live. Three layers, in this order:

1. **Primitives, never agentic.** Node, protocol, SDK, CLI, MCP and API expose
   deterministic operations: create, start, send, wait, observe, interrupt, stop
   and resume, with revisions, receipts and bounded monitoring. Every control
   and monitoring operation works from the CLI and the MCP and is battle-tested
   at scale before orchestration builds on it.
2. **Orchestration lives in Skills.** The swarm emerges from how a brain combines
   the primitives (fan-out, join, supervise, retry, review). Maia adds no hidden
   planner or agent loop.
3. **Optional decision layer for mass work.** A decision model (Jev through the
   Vercel AI Gateway, or the connected Codex/ChatGPT account) splits intents,
   classifies, routes and scores over supplied options; a stronger LLM plans the
   open-ended parts. It proposes; the Node validates and grants nothing. Every
   control action stays available without it.

| Slice | Deliverable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Status                                                                                                                                                                                                                 |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SP    | Vendor protocol, sandbox read-scope and subscription-billing spike                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Done (evidence in the decision record)                                                                                                                                                                                 |
| S2a   | Connection records: `connection create/list/show/login/enable/disable`; explicit account required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Done (source candidate)                                                                                                                                                                                                |
| S3    | Codex executor Session (read-only profile) in a Maia worktree; per-Connection slots; typed usage limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Done (source candidate; dogfooded limit, recovery, MCP containment)                                                                                                                                                    |
| S3b   | `session observe`: live turn, native activity, idle/stall health and process usage per Session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Done (source candidate)                                                                                                                                                                                                |
| S4a   | `turn wait`, `session stop`/`resume`, compact digests, `maia-orchestration` Skill for Claude Code and Codex                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Done for wait, stop, resume and the Claude Code plugin Skill (dogfooded fan-out and join); Codex Skill packaging pending                                                                                               |
| S4c   | `maia mcp`: coordinator tools generated from the protocol registry, no human-only operation, stdio for the plugin and Codex; the same server over SSH reaches another host's Node                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Done locally (20 tools; a headless Claude Code ran a two-worker fan-out through MCP alone); the Linux process host now exists as a source candidate, so SSH reach waits on vendor approval and a worker run on the VPS |
| S3c   | Desktop Session list with live runtime state, pushed from `observe.events` through the native relay                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Done (source candidate; Node-side push verified; in-window visual check pending)                                                                                                                                       |
| S6    | Claude executor Session through the Agent SDK with a fixed read-only tool policy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Done (source candidate; dogfooded containment, recovery, stop and resume)                                                                                                                                              |
| S1    | External-coordinator principal with an allow list; only humans answer or confirm                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Dependent on S4a                                                                                                                                                                                                       |
| S4b   | Question/answer loop and live tool approvals                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Dependent on S1                                                                                                                                                                                                        |
| S2    | Grants per Workspace/Project and `connectionPool` single/rotate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Dependent on S2a                                                                                                                                                                                                       |
| S5    | Coding workers (write profile, Claude Bash sandbox) and reviewed diffs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Dependent on S1 and qualification                                                                                                                                                                                      |
| S7    | Hundreds of concurrent Sessions across accounts and hosts; raise the Node cap (8 today) and per-account cap (16) from measurements; on Linux, first keep a worker from changing the modes of shared or sibling cgroup control files (review finding F1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Dependent on S2                                                                                                                                                                                                        |
| S8    | Decision layer: a Node-owned evaluation operation (Jev through the Gateway, or a Codex/ChatGPT-account Session) that Skills call to split, classify, route and score                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Dependent on R10a; dependency, Gateway key and paid-call approval                                                                                                                                                      |
| S9    | Mac Control Node plus Master VPS execution, driven from Claude Code and the desktop app, dogfooded end to end                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Dependent on a Linux native process host (cgroup v2), then MN0–MN3; first step is an independent VPS Node reached over SSH MCP                                                                                         |
| S10   | Autonomous remote execution node: given SSH access, `maia` (or an agent through the Skill) probes the host, installs a pinned private runtime and the Linux process host, registers a user service and enrolls it, with no manual steps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Linux process host source candidate done (cgroup v2 hard containment, checked on the VPS); install and service automation next; enrollment on MN1                                                                      |
| S11   | Discovery and adoption: list existing Claude Code and Codex sessions (metadata only: id, working directory, repository, last activity, live or ended) and Git repositories; propose Projects; adopt an ended session by resuming it under a Maia Session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Next                                                                                                                                                                                                                   |
| S12   | Live Session streaming and attach: one item vocabulary for every harness; Node ingest with an in-memory live lane (33–50 ms coalescing) and a durable lane (about 400 ms checkpoints), replacing the 5-second observation poll; Codex, Claude and Pi adapters keep deltas, proven by recorded fixtures; `session.attach` (subscribe, replay or snapshot, `synchronized`, epoch, open approvals re-sent); SDK `attachSession`, one `client-core` reducer, `maia session attach`, Desktop timeline, pushed terminals; benchmark gate p95 under 100 ms locally at 1 and 100 Sessions. Design: [live Session item stream](./docs/maia-node/architecture.md#live-session-item-stream)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Next; protocol → Node → adapters → SDK/CLI → Desktop                                                                                                                                                                   |
| S13   | Maia as the single harness configurator: `~/.maia` and `<project>/.maia` are the source; one adapter per harness (Claude Code, Codex, Pi, Cursor, later others) owns that harness's user and project configuration (skills, rules, MCP servers, subagents and commands, hooks, permissions) through a manifest of managed files, never overwriting hand-written content; drift detection; preview, confirmation, backup and receipt for every write; a capability table per harness with native projection or explicit fallback; skills requestable per Session or turn; Skills are installed through the pinned `skills` CLI (`npx`, telemetry off, copies) and Maia's agent falls back to `.agents/skills` in trusted Projects. Operations only, no hidden decisions: `config.resolve`, `config.plan` (diff per harness and Node), `config.apply` (confirmation, receipt) and `config.drift`; keeping environments in sync is a Skill or a scheduled routine calling them. The caller names the harness and account, or asks the Node to apply an explicit, inspectable rule (capability, usage, availability). Across Nodes: the control Node sends the desired configuration as a versioned digest, each Node applies it with its own adapters and local (per-OS or per-Node) overrides and reports the applied digest and drift, so an agent behaves the same locally and remotely; required tools and versions are checked per Node; secrets are never copied between Nodes, each Node signs in on its own | Next; design: [harness configuration](./docs/maia-node/harness-configuration.md)                                                                                                                                       |
| S14   | Fleet in minutes: `maia node add <host>` over SSH installs the pinned runtime and service (RL3), the `node.hello` handshake (RL2) checks compatibility, an SSH stdio bridge carries requests and S12 streams, and the CLI, MCP and Desktop address several Nodes; the caller chooses the Node for each Session, reading capacity from S15 (placement policy lives in Skills)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Dependent on S10, RL2 and RL3; S12 for live views                                                                                                                                                                      |
| S15   | Host observability on every Node: machine CPU and load, memory and swap, disk per mount, temporary-directory size, process count and listening ports; per agent the existing native metrics plus worktree and temporary disk use and its open ports (on Linux, listening sockets mapped to the tree's cgroup); bounded sampling through system interfaces; admission refuses new Sessions past disk or memory thresholds with a stated reason; the same view for remote Nodes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Next; per-agent native metrics exist, machine metrics do not                                                                                                                                                           |
| S16   | Port leases: each Node owns a configurable port range; a lease (port, lease id, owner Session, expiry) is granted only after a bind probe proves the port free and is injected into the agent environment; agents can request more through MCP or the CLI; leases end with the Session's cleanup proof, by expiry without renewal, and by reconciliation at Node start, so nothing stays locked; on Linux, Landlock restricts TCP bind to the leased ports (a block reserved at launch); listeners without a lease are reported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Next; reuses the provider-pool lease pattern (exclusive, TTL, idempotent release)                                                                                                                                      |
| S17   | Agent-to-agent messaging, a swarm fundamental: enable `session.message.send` and `session.inbox.check`/`ack` (and `run.inbox.*`), registered today but rejected at runtime as unsupported; exact Session addressing (no `all`); a worker messages its parent or its own children and the parent relays (no sibling discovery); the sender needs a grant on the target, durable per-inbox order with cursors and receipts, idempotent sends, delivery into the target harness as turn input through its adapter, visible in S12 streams; generated CLI and MCP tools; scale-tested with a fan-out/join Skill                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Next, prioritized with S12                                                                                                                                                                                             |
| S18   | Roles, plugins and simple swarm guards. Plugins: Codex through `maia mcp` (completes S4a's pending Codex packaging); Claude Code through the CLI and the Skill by default, MCP optional. Skills per role: `maia-orchestration` only in the user's plugin, `maia-worker` (message the parent, inbox, port leases, own status) injected only into worker Sessions, so S13 projects three scopes: shared, orchestrator-only and worker-only. Each worker gets a Session-bound credential (reusing the Invocation attachment); in that context the CLI and MCP list only what the Node allows. Guards, Node-enforced with typed errors and configurable in `.maia`: Session depth (`maxDepth` 1 by default, so workers do not create Sessions), live children per parent, and messages per sender per minute. Everything else stays in Skills                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Next, with S17                                                                                                                                                                                                         |

## Ready-to-develop sequence

R IDs are delivery slices, PF IDs are user stories, and DF IDs are dogfood suites.
They are documentation identifiers, not new runtime resources or operation IDs.
Every row ships only its supported bounded slice; no fake success paths or empty
UI controls stand in for missing Node operations.

**R0a is the cross-cutting source-organization and remediation track below.** It
closes structural and shared-boundary gaps alongside the owning product slices;
it is not permission for a big-bang rewrite or a prerequisite to migrate every
unrelated file before delivering a bounded feature.

| Slice / status                                                                   | Entry conditions and remaining deliverable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Owning code after protocol/SDK                                                                 | Exit stories / suites                                     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **R0 — acceptance closure / Next**                                               | Reconcile existing Project create/rename CLI candidate with current source, artifact digest and independent review. Preserve existing accepted container/Project work. Close packaging, parity or acceptance failures without bypassing exhausted task/review gates. Record exact supported operations and release-disabled reasons.                                                                                                                                                                                                                                                                    | `apps/cli`, `services/node` application tests; existing protocol/SDK consumers                 | Existing metadata regression tests; DF-00, DF-01          |
| **R1 — portfolio reads and scope / Next**                                        | Build on accepted container/Project reads; add offline per-command --schema inspection (PF/DF-26), retaining current wire meanings through R1b. Add missing bounded Workspace/Project/Session snapshots, authoritative graph read projections, per-client selection, context manifests, event coverage/cursors and scoped search. Filter by coordinator discovery ceilings as well as human grants before traversal/counting. Separate selected UI detail from command authority. No global mutable focus singleton.                                                                                    | Node observation/storage/configuration; `packages/client-core`                                 | PF-01/02/13/22/24/26; DF-01/02/09/22/24/26                |
| **R2 — usable local execution / Next, launch blocked on containment**            | Freeze the OS/profile matrix and qualify the chosen local hard-containment adapter. Add repository-free directory authority and exact environment preparation without inventing a new Project identity. Preserve local placement, durable history and restart behavior. Unsupported shell/filesystem guarantees fail closed.                                                                                                                                                                                                                                                                            | Node environment/session/process owners; `packages/agent`                                      | PF-02, PF-05; DF-03, DF-04, DF-10                         |
| **R3 — persistent conversations and delegation / Dependent**                     | R1; R10 additionally gates automated LLM + Jev coordinator behavior; R2 gates environment/code execution, not ordinary Workspace conversation metadata. Support multiple ordinary Sessions in an empty Workspace without a Project/repository/Execution Environment or coordinator. Closed Maia/Workspace/Project owners and separate Session histories/grants; canonical-home uniqueness is not ordinary-Session uniqueness. Preserve lifecycle/replay/history and owner-aware activation gates. Project execution stays separately admitted through parent-mediated delegation; no sibling discovery. | Node Session/message/grant owners, agent tools, client core                                    | PF-03/04/13/22; DF-04/05/09/22                            |
| **R4 — Workspace/Project learning / Dependent**                                  | R1 for manual library/retrieval; R3 and R10 for automatic conversational learning. Automatically build and maintain scoped KBs, memory and reusable Skills from submitted requests, corrections and evidenced work under a confirmed learning policy. Future workers reuse relevant admitted context without manual saving. Include provenance, correction/forgetting, strict owner-partitioned retrieval/caches, explicit Project-to-Workspace promotion and export controls; see the learning contract below.                                                                                         | Node context/artifact/resource/storage owners, agent context adapter                           | PF-06/22; DF-06/22                                        |
| **R5 — finish and review work / Dependent**                                      | R2/R3 and R4 output references. Multi-repository environment bindings, diff/test evidence, artifact previews/downloads, reviewed integration/merge/export and conflicts. Freeze a concrete reviewed Git/hosting capability before PR side effects; keep offline Git fixtures as the default.                                                                                                                                                                                                                                                                                                            | Node execution/artifact/effect owners, CLI review, client inspectors                           | PF-07; DF-07                                              |
| **R6 — local plus remote pool / Dependent**                                      | MN0 may start in parallel with R1/R2. Deliver MN0–MN5 below using R1/R2/R3 contracts. Identity, secret handling and destination containment are prerequisites, not optional network polish. Remote read-only and remote coding are separate qualifications.                                                                                                                                                                                                                                                                                                                                             | Node enrollment/placement/process/reconciliation, agent adapter                                | PF-05, PF-08, PF-14; DF-03, DF-08, DF-10                  |
| **R7 — text and voice everywhere / Dependent, early read slice**                 | V0 read/clarification follows R1 and authenticated voice transport. V1 worker control follows R3 and the selected local/remote operation's qualification; V2 live audio follows explicit device/provider approval. Text-first direct controls and same-target voice in every Session; no mandatory coordinator hop. Manual/media controls remain independent of Jev; AI routing follows R10 readiness. See voice contract below.                                                                                                                                                                        | Node voice/routing/services, SDK voice policy, `packages/client-core`, platform audio adapters | PF-09–PF-12, PF-18; DF-11, DF-12, DF-13, DF-18            |
| **R8 — attention and recurring work / Dependent**                                | R1/R3/R4. One attention inbox for approvals, failures, unknown outcomes, finished outputs and budgets; R10 adds journal-driven, selectively delivered feedback, not another truth store. Add bounded schedules first; then separately admitted connectors for PR/CI/issues/messages with event dedupe, retry/reconcile, revocation and retention.                                                                                                                                                                                                                                                       | Node Routine/message/observation/Connection owners                                             | PF-15, PF-16; DF-14                                       |
| **R9 — connected client and release / Dependent per capability; R9a migration**  | R9a migrates all product-view composition to json-render through the shared SDK/catalog, independent client engines and Jev-assisted bounded presentation. Project/worker controls follow each accepted business slice; do not wait for every future view or live evaluator. Qualify multi-client fairness/faults, Desktop accessibility/reconnect/packaging and physical mobile parity.                                                                                                                                                                                                                | `apps/client`, `packages/client-core`, `apps/desktop`, platform transports                     | PF-01–PF-18 as exposed, PF-27/28; DF-09/13/15/16/18/27/28 |
| **R10 — evaluation foundation / Next contracts; adaptive consumers / Dependent** | R10a: scope-bound evaluation with internal/SDK/CLI and granted coordinator/bot projections, excluding worker evaluation tools. R10b: router-first LLM + Jev automation, central setup/context, bounded work/feedback queues and R9a presentation. Manual controls and lifecycle tracking remain independent of AI readiness.                                                                                                                                                                                                                                                                            | Node evaluation/context owners; existing client components                                     | PF-17/23/24/29; DF-17/23/24/29                            |

### R0a — scope-first organization and architecture remediation

**Approved plan; strict lint tooling is a separate deliverable from migration and
runtime fixes.** The [source-organization specification](./docs/source-organization.md)
owns the complete folder/export/test contract, target package layouts, reviewed
findings, phase acceptance and recovery. Keep existing packages and authority:
protocol -> public SDK -> Node -> CLI -> applicable client/voice projections.
Every ordinary implementation scope has an export-only index and colocated tests.
Use explicit native/framework exceptions, never blanket source ignores or a legacy
allowlist. Existing violations remain errors until the owning migration closes.

| Phase                                            | Deliverable and owner                                                                                                                                                                                           | Entry / exit and product mapping                                                                                                                                                                    |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SO0 — baseline / Next**                        | Integration and scope owners freeze current hashes, peer ownership, exports, runner discovery, budgets and existing failures. Recheck the historical audit; do not assume its nine parity findings still apply. | Exact bounded scope, retained baseline and independent review path; no takeover or dirty-tree reset.                                                                                                |
| **SO1 — parity and status / Next**               | Protocol/SDK/CLI tooling closes actual registry/help drift and reconciles component status. Preserve authored request-binding checks while reducing duplicated metadata.                                        | Current-target parity and contract tests pass; source-present, integrated, verified and release-qualified stay distinct. R0.                                                                        |
| **SO1a — tooling hardening / Next**              | Quality/ESLint, hook, build and package owners close the eight [review gaps](./docs/source-organization.md#so1a--tooling-hardening-before-structural-migration); planned, not implemented by this docs update.  | SO0; reliable discovery/cache/staged checks, boundary/framework fixtures, meaningful scope review, config-policy agreement and parser guards. Independent evidence gates SO2 per affected surface.  |
| **SO2 — structural pilot / Dependent per scope** | SDK owns a small unclaimed scope, then requester/client and client-core scopes. Move implementation/tests together; indexes export only; public package imports stay stable.                                    | SO0/SO1 plus accepted SO1a checks for the affected surface; nested tests collected, scoped checks and public artifact/import parity pass. Structural moves separate from behavior fixes.            |
| **SO3 — request lifecycle / Dependent**          | SDK and client-core consolidate Effect-owned orchestration, cleanup and uncertain mutation acknowledgements behind the existing public facade.                                                                  | Pre/post-dispatch cancellation, timeout, malformed/correlation failures, original-key reconciliation and affected mutation regression tests. No blind replay or loss of operation-specific binding. |
| **SO4 — client isolation / Dependent**           | R1/R7 protocol/SDK/Node owners separate local focus from command authority and replace refresh-driven global voice-context eviction with owned bounded admission.                                               | Two-client target/refresh races, stale/wrong-owner denial, reconnect and durable-work survival; R1b wire compatibility retained. PF/DF-28 qualifies the declared multi-client minimum.              |
| **SO5 — observation delivery / Dependent**       | Node/SDK observation owners separate commit wake-up from heartbeat, bound each observer and preserve control/worker fairness.                                                                                   | Event-after-empty-read regression, real replay/gap/cancel/slow-consumer tests, bounded overload and measured existing latency/DF-28 budgets. R1/R9.                                                 |
| **SO6 — remaining scopes / Incremental**         | Client/CLI/protocol/agent/Node owners finish scoped migration, keep React thin and native adapters explicit, and remove obsolete internal forwarders after consumer migration.                                  | Per-scope contract/build/import/renderer checks; measured artifact/startup impact where relevant. Full layout completion requires zero outstanding structural errors, not suppressions.             |
| **SO7 — presentation / Dependent**               | R9a owners qualify dependencies/catalogs, migrate deterministic product composition, then qualify Jev-backed AI mode after R10a.                                                                                | PF/DF-27 view parity and PF/DF-28 isolation/fault/performance evidence. Trusted authored components, Effect Schema and provider-down operation remain required.                                     |

Recommended order: SO1 and SO1a -> SO2 -> SO3 -> SO4 -> SO5 -> incremental SO6 -> SO7,
with SO0 repeated for each admission. Harden test discovery and lint-cache inputs
first, then staged validation, fixture safeguards and dependency/framework checks.
SO1/SO1a may proceed together where their ownership is coordinated. Shared tooling
and each pilot's applicable runner/platform checks must pass before SO2; explicitly
tracked cases for other packages gate their own migrations, not an unrelated
repository-wide rewrite. Independent scopes may proceed in parallel once ownership
and contract dependencies are clear. R2/R6 containment, R3 owner-aware
conversations, R4 learning, native devices and release qualification retain their
own gates; a renderer migration does not fix shared context or stream latency.

**Enforcement exit:** root/client/site ESLint entrypoints reject forbidden layouts
at error severity; real-config positive/negative fixtures and tooling checks pass.
SO1a additionally requires trustworthy execution/cache/staged evidence and the
specified boundary checks; the earlier layout-fixture pass does not close these
new findings. Keep detailed acceptance in the canonical source-organization plan.
No automatic structural fixer, new lint dependency, shared-floor weakening or
production source relocation is part of this tooling admission. Report whole-tree
legacy and unrelated failures explicitly; fixture success is not a clean-repository
claim. The final repository gates remain `pnpm check:quality` and `pnpm test`.

### Schema-only CLI inspection — R1

**Approved target, not implemented.** Add `--schema` (default `output`) and
`--schema=input|output` to registered resource commands, using the
[schema-only rules](./docs/reference/contracts.md#schema-only-inspection).
Users inspect the command they intend to use, not a separate contract subsystem.
Return only deterministic, versioned, self-contained JSON Schema from the installed
artifact; `--json` is redundant. Input is normalized operation parameters; output
is that command/version's full ordinary JSON success/error response. No runtime
IDs or inputs are required, and schema mode never executes the operation, reads
stdin, resolves profiles/credentials, creates transports, starts/connects to Node,
loads runtime plugins, calls providers or mutates state. Reject runtime/streaming
options, unsupported forms and missing schemas without execution fallback.

Extend protocol-owned generation, shared SDK/schema artifacts and the existing
CLI command parser/output path; do not add a new service, validator, general
operation dispatcher or dependency. Existing Node handlers/authorization remain
unchanged. Registered candidate commands may expose schemas without becoming
executable; unknown future plural names stay unknown. Preserve R1b meanings and
normal command/Agent passthrough behavior. CLI, SDK and admitted tool projections
share definitions, while active tool visibility stays Session/activation-bound.

**Owners:** protocol schema/registry generation, SDK artifacts, CLI parser/help and
output tests. **Exit:** PF-26/DF-26: complete raw-schema output, no-effect sentinels,
no Node/credentials/network/stdin requirements, deterministic bundled references,
representable schema/error fixtures, parser/size/failure cases, surface parity and
existing-command regressions. This R1 foundation does not wait for autonomous
coordinators, Jev, remote execution or completion of every snapshot view.

### R1b — Workspace and Execution Environment naming

**Approved documentation target; implementation to be scheduled with dependent
schema work, not an immediate rename or a blocker for unchanged supported reads.**
The [naming contract](./docs/reference/contracts.md#workspace-and-execution-environment-naming)
is authoritative. Reserve Workspace for organization and Execution Environment
for execution; use Execution Node and Execution Profile for host and permissions.
Remove Container/Execution Workspace from new product labels while retaining
explicitly labelled current-source and historical references.

- Freeze a versioned compatibility decision: organizational `container.*` becomes
  `workspace.*`; execution `workspace.*` becomes `environment.*`. Organizational
  `containerId` and execution `workspaceId` become distinct new-version
  `workspaceId` and `environmentId` fields. Do not silently reuse a method or
  change an old request's meaning; mismatched contracts fail closed.
- Preserve exact old identities, memberships, Session/assignment links, grants,
  filesystem paths, events, history, receipts and original retry/confirmation
  bindings. Define retained-ID validation and any storage migration/refusal;
  no prefix rewriting, duplicate aggregates or parallel Node writer.
- Implement protocol → SDK → Node → built CLI → applicable agent/voice/client
  projections. Coordinate R1 snapshots, R2 environments and R3 owner schemas
  against the same mapping; do not implement two competing naming models.
- Qualify mixed-version reads/mutations, old proof/receipt reconciliation,
  wrong-kind/version denial, empty/populated migration, rollback, backup/restore
  and downgrade refusal before release or separately approved live migration.
  Follow the contract's deprecation policy rather than permanent ambiguous aliases.

**Owners:** protocol registry, existing Node organization/environment/storage
owners and their SDK/CLI/client projections. **Exit:** PF-25 / DF-25 plus affected
existing metadata, Session, placement and confirmation regression tests. This
slice neither adds a hierarchy level nor approves runtime implementation now.

### Ordinary Workspace Sessions — R3

The [Session ownership contract](./docs/reference/contracts.md#ordinary-workspace-session-ownership)
requires multiple ordinary conversations owned directly by a Workspace, even
with zero Projects. This is core R3 scope, not a new roadmap slice or merely an
optional coordinator feature. Creation must require no Project, repository or
Execution Environment and must not create or wake a coordinator. Keep exact
ownership separate from ordinary/coordinator designation and home-Session
uniqueness. Same-owner histories, provider contexts and Session-specific grants
remain isolated; shared knowledge follows explicit grants/learning policy.

Extend existing Session operations and owner-aware configuration/context paths in
protocol → SDK → Node → built CLI → applicable agent/voice/client order. Qualify
conversation-only activation separately; no synthetic Project, ambient working
directory, hidden environment or broadened execution tools. R2 remains required
for environment/code execution, not a reason to block ordinary metadata/history
reads. R1b supplies compatible names; current Project Session contracts remain
valid and unsupported new owner combinations are refused until qualified.

**Exit:** PF-03/PF-22, DF-22's empty-Workspace/multiple-Session cases, and WP-20/21
client acceptance. Prove explicit create/list/show/history and supported
continuation, restart, concurrent creates, lost-response replay, per-Session and
cross-owner denial, revocation, stable ownership after Project creation/delegation,
and old Project Session compatibility. No runtime implementation is claimed here.

### Coordinator ownership admission — R1/R3/R4

The [Swarm contract](./docs/maia-swarm/architecture.md#coordinator-ownership-and-visibility)
owns the strict visibility tree and delegation semantics; [Node](./docs/maia-node/architecture.md#coordinator-owner-isolation)
owns enforcement. R1 filters all catalogs, search, graph edges, counts and cursors
before exposure. R3 freezes closed global/Workspace/Project owner identities,
ordinary Session multiplicity versus canonical-home uniqueness, grants and
preserving migration/refusal behavior, then adds
bounded delegation through existing message/task/Session owners. No synthetic
operator Project, human-grant inheritance, direct sibling bridge or new workflow
runtime. A dormant Workspace model does not remove its authority boundary.

The requester owns its delegation record; the recipient owns accepted work and
workers. Correlation and reply references cannot reveal hidden siblings. Parent
sharing needs explicit content permission; lineage stays protected on Node.
Decomposition preserves source references, shared constraints, acceptance criteria
and dependencies; parallel independent work never bypasses scope or confirmation.
R4 partitions all derived knowledge, retrieval and invalidation by exact owner.

**Exit:** PF-22/DF-22 plus PF-03/DF-05 and PF-06/DF-06. Separate processes or prompts
are not full isolation: code-capable profiles also require R2/R6 containment and
cross-owner filesystem/network/credential denial evidence. Existing unsupported
owner kinds remain blocked until their registry, storage and client contracts pass.

### R9a — full json-render UI and isolated client engines

**User-selected migration target; next for inventory/contract admission, dependent
implementation, not current runtime support.** The
[presentation runtime specification](./docs/clients/presentation-runtime.md) and
[protocol requirements](./docs/reference/contracts.md#client-presentation-contracts)
own this slice. Full migration covers every product-view composition, not only
AI response cards. Shared registered components preserve trusted confirmations,
receipts, navigation, specialized canvas/terminal/media engines and native ports.
Only platform bootstrap and minimal renderer recovery stay outside the renderer.
No parallel legacy product backend or free-form generated UI code.

1. **Inventory and dependency gate:** reconcile the mounted UI/state matrix and
   retained components; map each view/action to registry, SDK inputs/results,
   platform admission and tests. Mark future owner-aware/graph/worker views as
   missing rather than implementing fake data. Pin the minimum official
   json-render packages and closure; verify Effect Schema compatibility,
   Expo/Tauri/native rendering, accessibility, licenses and reversible artifact
   rollout before installing. No handwritten duplicate operation validators.
2. **Protocol and SDK:** freeze finite catalog/spec/patch schemas, authenticated
   view identity and generation, source/policy revisions, negotiation, errors,
   stream cancellation/reset and mechanical action parity. Keep presentation and
   authoritative resource updates distinct. New business operations still finish
   their ordinary CLI-first slice; no standalone generation API or renderer HTTP.
3. **Node and isolation:** compose approved specs from authorized resource reads.
   Use Node-owned bounded presentation workers for process-risk generation and
   Jev evaluation, outside critical control/worker paths. Enforce per-view/client/
   principal/global quotas, fair scheduling and control reserves, safe result
   reuse, slow-consumer fencing and finite lifetime. No second authority/service.
4. **Full deterministic migration:** move the currently supported shell, portfolio,
   conversation, questions, inspectors, preferences and trusted surfaces to the
   catalog; preserve all baseline states, failure paths and exact receipts.
   Specialized widgets remain authored. Keep narrow crash recovery independent;
   delete superseded view composition only after parity passes. Unsupported
   future capabilities remain honestly unavailable. Reconnect restores Node truth,
   not stale client ownership, and never replays a mutation or kills server work.
5. **Jev-backed adaptive runtime:** after R10a, use bounded authorized Choices/
   Scores/Booleans to select targets, evidence and components. Deterministic code
   builds specs. Exact manual views bypass inference; provider-down keeps manual
   views/control usable and reports affected AI mode unavailable.
   No call per client/render/audio chunk, no model authority over confirmations,
   no hidden paid retry and no focus stealing or cross-owner context export.
6. **Qualification:** PF-27/DF-27 closes the complete view inventory; PF-28/DF-28
   tests independent user-level Maia history versus client focus/media, at least
   8 admitted clients, 2x-ceiling overload, UI/presentation-worker faults, malformed
   streams, auth/cache isolation and paired p95 performance. Meet existing absolute
   client budgets and at most 10% healthy-client/control/worker p95 degradation on
   frozen matched fixtures. Record capacity/host limits; no full isolation or
   performance claim without evidence. Physical audio/mobile remain separate gates.

**Dependencies:** R1 supplies scoped reads/graph/observations, R3 supplies user-level
and ordinary Workspace Sessions, R10a supplies the evaluator required for AI mode, R2/R6
supply execution containment. Deterministic catalog migration can proceed against
existing admitted operations while those larger slices remain gated. Paused tasks
are not resumed by this roadmap or a peer message; owners must admit work through
their existing review/resource controls. No runtime/dependency/provider change is
performed by this documentation slice.

**Owners:** protocol registry and SDK; Node observation/evaluation/worker owners;
`packages/client-core`, `apps/client`, Desktop/mobile platform adapters.
**Exit:** PF-27/PF-28, DF-27/DF-28 plus affected DF-02/09/10/17/18/20/22/24 and
existing mounted UI/terminal/voice/interaction regression tests. The first adaptive
journey is attention -> worker comparison -> exact inspector -> trusted proposal.

### R10a — reusable semantic evaluation foundation

**Next contract slice, independently of autonomous coordinators.** Implement the
[Node semantic evaluation contract](./docs/maia-node/architecture.md#shared-semantic-evaluation)
in protocol → SDK → Node → built CLI → admitted agent tools order. One Effect
service exposes Choice, ordered Score and Boolean probability on bounded shared
state with named questions, inline or exact versioned rubrics. Internal services,
granted coordinators/bots and authorized external coordinators share one implementation.
Execution-worker tools exclude direct evaluation; central setup/context can use it
on their behalf. Coordinator-selected questions are supported beyond initial routing.

Freeze owner/export grants, result/error semantics, question/byte limits, stable
invocation/receipt reconciliation, retention, deadlines and cumulative budgets.
Provide disabled/live/deterministic Layers; validate distributions and preserve
provider-specific uncertainty. This is distinct from frozen Agent/Routine
`eval.run` experiments; no speculative operation name is advertised as available.
Review the experimental AI SDK/provider compatibility closure before dependency
changes. Approval of this documentation does not authorize new packages, live
credentials, paid calls or production activation.

**Exit:** PF-23/DF-23. Offline deterministic contract work can start now; live Jev
qualification needs explicit provider/data/spend approval and observed evidence.
Disabled/unavailable evaluation must leave ordinary SDK/CLI/Node controls usable.

### R10b — qualified adaptive consumers

**Dependent on R10a and each owning deterministic baseline; documentation target,
not implemented automation.** The canonical
[Swarm flow](./docs/maia-swarm/architecture.md#router-first-execution-and-attention)
uses one scoped coordinator implementation for Maia, Workspace and Project: LLM +
Jev with distinct grants/context/configuration/budgets. Execution workers stay LLM-only.
No separate router framework, scheduler, graph database or queue service is planned.

1. **Minimum CLI-first slice:** one already-supported read operation, an authenticated
   input lane, initial Jev routing, Node admission, bounded queue/journal records and
   evidence-backed dispatch acknowledgement before a delayed result. Freeze protocol
   → SDK → Node → CLI contracts and deterministic Effect tests first; no UI prerequisite.
2. **Central preparation:** R1/R3 provide exact owners and authoritative graph sources;
   Node maintains scoped Session context projections and compiles bounded manifests.
   Provider policy admits model/effort candidates; Jev judges relevant context/setup.
   Preserve required constraints and reject stale, forbidden or unsupported selections.
3. **Parallel branches and follow-ups:** bounded plan data references existing registry
   operations, destinations and dependencies. Independent branches proceed concurrently;
   named joins alone wait. Add fair admission, deadlines, cancellation, backpressure,
   per-owner/global limits and priority provenance. Initial evaluation composition
   allows one parallel assessment and at most one evidence-dependent follow-up;
   deeper coordinator loops require separately admitted cumulative budgets.
4. **Linked journals and selective feedback:** keep human input, internal requests,
   worker events and feedback distinct over shared infrastructure. Work/attention queues
   project Node events; acknowledgements distinguish queued from confirmed handoff.
   Add advisory Jev work/attention scores and event/time/context-triggered grouping,
   bounded deferral and deduplication. Preserve mandatory visibility and owed answers.
5. **Client context and delivery:** R9a adds independent ephemeral Desktop/mobile focus
   snapshots, input-generation binding and json-render visual updates. Text/voice are
   selective, scope-bound and consented, not broadcasts. Do not steal focus or rewrite
   queued command targets. R7 owns media; AI feedback cannot delay work or receipts.
6. **Outage and qualification:** required LLM/Jev loss blocks affected automation with
   typed unavailability, not deterministic/alternate-model AI fallback. Manual controls,
   resource views and reconciliation continue. Recover exact identities before retry;
   qualify scope, restarts, fairness, freshness, retention and existing performance gates.

**Owners:** protocol registry, SDK, existing Node/Swarm/evaluation/context/provider
services, Agent projections and client-core/platform adapters; no new package is
implied. **Exit:** PF/DF-29 plus PF/DF-17/23/24 and applicable R9a DF-27/28. Compare
relevance, missed constraints, abstention, injection resistance, latency and cost
against labeled deterministic baselines. Independent current-artifact review is
required; correlated scores are not verification. Hundreds of concurrent jobs is
a measured capacity target, not a property inferred from provider API quotas.

### R1a — external coordinator through CLI and Desktop

**Next, alongside R1; no autonomous coordinator prerequisite.** An authorized
external assistant must be able to work through the public CLI now: publish a
scoped question or progress update, let Desktop project it, and read the recorded
human response back. It must not write renderer state, impersonate a running Maia
coordinator, or fabricate an activation/worker lease. Reuse existing primitives;
implement the missing planned interaction operations through Protocol → SDK →
Node → CLI before mounting their client projection.

Start with bounded text and selection cards, including accessible Yes/No buttons.
Use the existing [interaction contract](./docs/reference/cli.md#interaction-and-response),
not arbitrary generated HTML, JavaScript, commands or callback URLs. Freeze the
external-request origin, exact Project/Session scope and record-only response
contract before implementation; an idle Session is not a waiting activation.
Node owns revisions, expiry, cancellation, answer validation, receipts and
reconnect recovery. Show provenance, target, pending/stale/answered state and
honest delivery failures. A first dogfood question can ask whether routine
progress updates should be shown; its answer changes no execution permission.

An ordinary answer never becomes consequential approval. For an action card,
reuse an already accepted operation's exact preview and trusted human confirmation;
show its normalized effect, target, revision and expiry, and reconcile its receipt.
The requesting assistant cannot approve its own proposal. Blocked Project metadata
acceptance is not bypassed; start approval dogfood with an independently accepted,
reversible operation on a disposable target.

R10 may later rank relevant questions or select admitted presentation variants
once this deterministic loop works. Jev does not generate executable UI, hide
required approvals, answer for the user or authorize an operation. Required AI
failure stops that automation, while the same manual text and buttons remain usable. This bounded R10 pilot does not
wait for autonomous coordinators or authorize new dependencies. Exit evidence is
a real CLI publish → native card → explicit human answer → CLI read journey,
plus wrong-scope, stale, replay, expiry, cancellation and provider-down tests.

### R11 — replace the daily Pi harness

**Next for inventory/contract work; implementation depends on the owning R
slices.** Inventory every extension/action and user resource under the explicitly
selected `.pi/agent` source. Reuse official Pi primitives already supplied by
`maia agent`; port reviewed behavior with provenance, not ambient configuration,
credentials or live runtime state. The observed source has **33 `pi-*` extension
directories**, plus agent definitions, prompts and Skills; names alone do not
prove enabled or working features.

The [migration plan](./docs/maia-agent/pi-harness-migration.md) defines AG0–AG5,
source manifests, owner mapping, local-vs-managed behavior, failure tests and
reversible cutover. The existing [capability disposition inventory](./docs/reference/cli.md#agent-codex-and-pi-config-capability-disposition)
remains the single feature/action map; do not add another plugin or scheduler.
Every source action needs a verified equivalent or an explicit user-accepted
deviation. Unimplemented/unsafe capabilities remain blockers to a full replacement
claim, not silently deleted from the checklist. Existing safety/task/goal/process
ports are extended only for measured missing behavior, not copied again.

**Owners:** `packages/agent` interaction/resource adapters, protocol/SDK, Node
runtime authority, Swarm orchestration, CLI/TUI and Desktop projections.
**Exit:** PF-19/PF-20/PF-21 and DF-19/DF-20/DF-21, plus all affected existing suites.
No modification to the running Pi harness or default shell launcher is part of
this documentation update.

### First implementation admissions

0. **R11-AG0:** freeze the secret-free Pi feature/action and resource manifest;
   read source-owner docs/tests, record license/revision/digests and map each
   behavior before porting. Never execute source startup hooks for discovery.
1. **R0 and R0a-SO0/SO1/SO1a:** inspect the existing candidate, current layout/parity
   failures and ownership, then recover their acceptance paths. Do not relaunch
   duplicate work or mark it accepted because historical tests passed. R0a's first
   structural pilot follows the current baseline, affected parity closure and
   accepted SO1a tooling-hardening checks.
2. **R1 and R1a:** finish the smallest authorized portfolio read/snapshot contract
   and DF-01/02 fixtures. In parallel, freeze and implement the external-coordinator
   question/answer loop above; deterministic typed cards precede optional adaptive
   presentation, and no autonomous coordinator is required.
3. **R2 and MN0 in parallel:** name the containment/identity prerequisites and
   supported host matrix. Their contract/denial work can progress without live
   workers, models, cloud accounts, SSH access or a running production Node.
4. **R3 plus R7-V0:** freeze distinct owner/visibility and parent-delegation
   contracts, then deterministic conversations and synthetic transcript fixtures.
   Run DF-22 discovery/ownership denials before admitting coordinator scopes. Do
   not activate microphones or emulate execution while containment is blocked.
5. **R10a in parallel:** freeze the shared evaluation contract and deterministic
   SDK/CLI/agent call path. Do not wait for R10b UI optimization or block R1–R4
   on a provider; SDK upgrades and live evaluation retain separate approval gates.

For each admission record: exact operation IDs reused/added, schemas/errors,
actor/grants, surface exposure, revision/confirmation policy, migrations and
recovery, bounds/deadlines, owner files, failure tests, PF/DF mapping and an
independent review path. A contract gap is named work in that slice, not a reason
to add a parallel framework. This plan is ready to **start contract slices**;
it does not pretend every future wire schema or platform adapter is frozen.

## Multi-server worker execution within one control domain

```mermaid
flowchart TD
    Desktop[Full Desktop app - text and voice] --> API[Authenticated master VPS API]
    CLI[Manual CLI or public SDK] --> API
    Voice[Optional coordinator brain] --> API
    API --> Control[Master VPS Control Node and Swarm services]
    Control <--> Store[Durable state, evidence and receipts]
    Control --> Local[VPS-local supervisor and Maia workers]
    Control --> Laptop[Desktop computer - enrolled execution supervisor]
    Laptop --> LW[Local-to-user Maia workers]
    Laptop --> Events[Authenticated observation ingress]
    Control -->|Fenced assignments| A[Server A execution supervisor]
    Control -->|Fenced assignments| B[Server B execution supervisor]
    A --> WA[Maia workers]
    B --> WB[Maia workers]
    Local --> Events
    A --> Events
    B --> Events
    Events --> Store
    Store --> Views[Authorized snapshots and updates]
    Views --> Desktop
    Views --> CLI
    Views --> Voice
```

- Use the existing Maia Node executable's reduced execution-only composition,
  with an exclusive supervisor lock and bounded assignment/evidence spool. It
  does not open Control SQLite, run another scheduler or serve a worker API.
  Connect outbound to one pinned Control through the owning HTTP/WebSocket
  transport; no new RPC protocol, SSH dispatcher or direct remote SQL.
- Verified owner/managed-admin authorization and a separate machine principal
  precede enrollment. The existing local bearer is not enrollment authority.
  Reuse the one-use five-minute challenge, scoped certificates, tailnet mTLS,
  revocation and secure-store contract. Team UI/invitations are not prerequisites.
- Enrollment can have zero environments. Placement binds exact Control/Execution
  Node, Project, Execution Environment, Session/activation, worker
  incarnation, capability/profile evidence, lease epoch, deadline and budget.
  Local capacity is not reinterpreted as an enrolled remote Node.
- One Project can use local and several remote hosts; one host can serve multiple
  authorized Projects. Paths and source files are not implicitly replicated.
  Prepare exact checkouts/directories and digest-verified authorized artifacts.
- Use five-second heartbeats/four-miss placement stop as the existing target.
  MN0 freezes lease TTL, skew bounds, local monotonic expiry enforcement, spool
  quotas and recovery evidence. A lost heartbeat stops placement, not proves
  cancellation. Revocation fences writes; unreachable external effects remain
  uncertain. Reconcile lost acknowledgements before replaying starts.
- Handoff is plan → drain → fence → prepare → assign → reconcile, not live process
  migration. Destination readiness and source/effect safety are mandatory. On
  Control outage, no fresh admissions/renewals; local supervisors obey finite
  leases. V1 has no Control high availability or automatic failover.
- A client can close while an independently hosted Control and worker continue.
  Sleeping the machine hosting the Control Node does not preserve availability.
- First remote candidate: separately granted `managed-read-only`. Editing,
  shell, builds and tests by managed workers, locally or remotely, require a named
  approved containment adapter for each OS/architecture. The unsandboxed
  `local-operator-workspace` escape hatch is forbidden for Agent/Project/Routine/
  voice/peer execution, not merely remote execution. A worktree is not a sandbox.
  Record separate read-only-pool and coding-pool verdicts; the former never passes
  the latter's user journey.

| Stage   | Required deliverable                                                                                                                                                   | Entry / exit                                                                                     |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **MN0** | Registry/SDK machine principal, runtime/channel/storage contract, administrator bootstrap dependency, operation gap inventory, schema/bounds and supported host matrix | No runtime launch; contract and denial tests; DF-03/08 fixtures                                  |
| **MN1** | Enroll, inspect, rotate, revoke exact Node                                                                                                                             | MN0 + qualified identity/transport/secrets; replay/expiry/foreign-domain denial                  |
| **MN2** | Prepare an exact environment and place one read-only worker                                                                                                            | MN1 + qualified profile; resource reservation and idempotent launch; no implicit write authority |
| **MN3** | Observe, steer/cancel, transfer artifacts and reconcile receipts                                                                                                       | MN2; cursors, stale fences, lost acknowledgements and slow-observer tests                        |
| **MN4** | Two-server pool plus local capacity; drain/handoff/recovery                                                                                                            | MN3; capacity races, partition/reboot, unknown effects and nonduplication; DF-08/10              |
| **MN5** | Project/client/voice projections of actual placement and readiness                                                                                                     | MN3/R1 and relevant R7/R9 portions; manual parity, no inferred health                            |

Detailed owners: [Node composition](./docs/maia-node/architecture.md#execution-only-composition-target),
[process and spool](./docs/operations.md#execution-only-process-target),
[enrollment](./docs/operations.md#identity-enrollment-and-secrets),
[placement](./docs/maia-swarm/architecture.md#placement-and-multi-node-scale).
No remote release claim until real multi-host DF-08/10 and approved provider
qualification pass; localhost mocks alone are insufficient.

## Master VPS and full Desktop delivery

This is the primary requested deployment, not a read-only dashboard or SSH
console. Reuse R6 enrollment/placement and R9's one Expo/Tauri application. The
master VPS keeps Node state and deterministic orchestration; optional global and
Project coordinators run as ordinary managed Maia Agent Sessions there or on an
explicitly assigned qualified host. Desktop owns input/rendering only.

- **Full control:** configure admitted Workspaces/Projects, open every permitted
  coordinator/worker chat, send text or voice, inspect evidence/usage/queues,
  choose eligible placement, steer/cancel, approve exact operations, manage
  routines, drain/revoke capacity and reconcile failures through public SDK.
  Missing backend support is visibly unavailable, not a decorative control.
- **Connectivity:** Desktop and the laptop execution supervisor separately
  authenticate to one pinned VPS Control Node over qualified private transport.
  Their user/device and machine identities are not interchangeable. Workers have
  no direct Desktop API and never inherit the user's broad control credential.
- **Availability:** close/restart Desktop without stopping VPS work. Laptop sleep
  makes its capacity stale and triggers the finite lease/recovery policy; do not
  claim its local workers run while asleep. VPS outage blocks new control/renewals
  and shows stale/unknown state. No automatic local controller, replicated SQLite,
  live process migration or unattended replay substitutes for reconciliation.
- **Host prerequisite:** explicitly qualify the chosen Linux VPS distribution/
  architecture, service manager/process ownership, secure machine/provider secret
  storage, rotation, filesystem/network/process containment, disk/spool bounds,
  backup/restore, update/rollback and logging. macOS Keychain evidence is not Linux
  evidence. Name any missing adapter/dependency before approval and implementation.
  Likewise qualify local macOS/other Desktop-host execution independently.
- **Data boundary:** repository roots are host-specific. Local private files stay
  local unless an exact export/artifact/context policy permits transmission;
  choosing the VPS does not upload a home folder, credentials or all transcripts.
- **Operator validation:** PF-21/DF-21 proves real full Desktop control of laptop
  workers and VPS/other-host workers, disconnect, drain, updates and recovery.
  It uses separately consented disposable hosts and never restarts a live VPS.

## Dozens of Workspaces from one interface

R1/R9/R11 must qualify PF-20/DF-20 with a deterministic baseline of **24 Workspaces,
96 Projects, 1,000 retained Sessions and 24 simultaneous worker activations** spread
across laptop capacity, VPS-local capacity and two Execution hosts. Use a 2x
fixture and declared saturation cases; these are test targets, not shipped
capacity claims or authorization for paid workers.

One authorized aggregate feed plus bounded detail reads powers portfolio search,
attention, Project navigation and concise spoken answers. Never launch one stream,
coordinator model loop or evaluator call per displayed Project. Keep inactive
coordinators dormant and context scoped; explicit concurrency/spend reservations
limit actual work. Test duplicate spoken names, pagination, restricted clients,
rapid text/voice target switches and stale server state at this scale. Measure
p95 UI focus/event delivery, memory/CPU/queue/spool use and voice round-trip costs
against the owning client/operations budgets before a capacity claim.

## Portfolio voice contract

Text is the default input and complete fallback; the user may primarily choose
voice. Both are peer interfaces to the same message/control operations, never
privileged operators. Reuse existing bounded text and voice boundaries; close
readiness gaps instead of making another backend or requiring every request to
traverse a model agent.

Every global, optional Workspace/Project coordinator, worker and ordinary Session
has a text composer plus a capability-aware voice control. A typed or spoken
message addresses the visible exact Session; global routing occurs only when
explicitly requested in an authorized global scope. Starting voice in a worker
chat does not wake a coordinator or create a second durable chat. Keep one active
capture target per client; changing Session while speaking must stop/close or
explicitly rebind capture, never silently send the unfinished turn elsewhere.
Typed send and voice finalization share a target-bound client turn identity.
Same key + same actor/Session/normalized payload returns one receipt; same key +
different payload is a conflict with no second send/start. A correction after
submission is a separately authorized new instruction, not a changed retry.
DF-18 races both identical and differing text/speech payloads. Drafts and pending
previews remain target-bound.

Only deliberately submitted messages/normalized operations persist under the
Session policy. Unsubmitted typed/dictated drafts are target-bound client memory,
not Node history, audit content, disk drafts, or worker/evaluator input. Capturing
speech may transmit it to the selected speech provider under explicit voice data
consent; that does not authorize further draft export or passive transcript
retention. Partial speech, raw audio and full transcripts are not silently stored;
full transcript persistence remains opt-in. Dictation may be edited before send.
Provider/audio failure preserves in-memory drafts where possible, closes owned
media and never automatically resends. Renderer crash may lose unsent drafts;
report that loss instead of persisting them covertly. Submitted history/receipts
recover from Node.

1. **V0 — understand and inspect:** explicit foreground capture or synthetic
   transcript → exact authorized candidate lookup → resolve/clarify → bounded
   portfolio read → grounded response with freshness and target labels. One
   global conversation may span authorized Workspaces; detailed worker history
   is retrieved only when needed. Duplicate names and “that worker” require
   unambiguous prior identity, not guesses based on the last UI click.
2. **V1 — act:** produce a proposal using already qualified operation contracts.
   Resolve phrases such as “pause work in both Workspaces” to a frozen, bounded
   list of exact eligible targets. Display Workspace/Project/server, operation,
   expected effects, revisions, expiry and any exclusions before trusted
   confirmation. One proof authorizes one registered operation ID with its exact
   normalized input and supported frozen target set. Different operations require
   separately bound proofs/confirmations; a multi-Project request is not a shared
   proof or new batch operation. Exceeding the bound requires explicit smaller
   selections. No generic `all` or hidden automatic mutation pagination.
3. **V1 — reconcile:** a confirmed multi-target composition has separate receipts
   and visible partial outcomes, not an invented distributed transaction. Keep
   the original keys after disconnect; never repeat work on a revised transcript
   or an inferred “yes.” “Stop talking” stops playback; “cancel the reviewer” is
   exact worker control. Stop-capture and safety controls never wait for Jev.
4. **V2 — qualify real speech:** test actual microphone/speaker, interruption,
   ambiguous names, noisy speech, corrections and network loss on approved
   devices/providers. No raw audio retention; separate optional transcript
   content from minimal redacted operation/audit records. Visible recording state,
   permission denial and text/CLI fallback are mandatory.

Current human-only confirmations still require a trusted screen/CLI gesture.
Fully hands-free consequential approval is **not** promised. A future accessible
trusted alternative needs its own reviewed identity/consent contract; voice-model
output cannot mint proof. Revocation or any changed target invalidates a preview.

## Shared observability, automatic learning and optional optimization

R1 first extends actual domain reads and existing observation ingress into
bounded authorized snapshots, not a new monitoring backend. Include Node
identity/epoch, principal/scope/policy revision, observed time, source revisions,
coverage, signed cursors and reset reasons. Preserve per-owner sequence and causal
links without inventing global ordering. Recheck grants on pagination, replay,
content fetch and export; isolate slow observers and bound spools/fan-out.

R4 adds **automatic Workspace/Project learning**, not just a manually populated
library. Coordinators turn eligible requests, corrections, decisions and evidenced
worker results into scoped knowledge, memory and reusable Skills. After the user
confirms the bounded learning policy, ordinary low-risk updates publish and are
reused automatically; users do not need to approve every note or write Skills by
hand. Wider sharing, executable additions and permission/configuration changes
still require their own explicit approval. Project-to-Workspace promotion is an
exact reviewed scope change, never implicit inheritance of private Project data.

The [coordinator learning contract](./docs/maia-agent/coordinator-learning.md)
owns scopes, provenance, automatic authoring/admission/use, correction, revocation,
forgetting, budgets and official Cursor/Claude references. It supersedes the
manual-only/blanket no-automatic-memory interpretation, not the ban on ambient
history injection or self-modifying authority. Snapshot state, durable knowledge
and reusable procedures remain distinct. Workers receive bounded, attributed
context and exact admitted Skill versions, never every conversation in a prompt.

Manual knowledge storage/retrieval remains deterministic. Automatic R4 learning
uses the shared coordinator path after R10 admission, not an independent learning
brain. The [Node context contract](./docs/maia-node/architecture.md#session-context-graphs-and-linked-journal-views)
owns authorized retrieval, Jev selection, code-compiled manifests and mandatory
constraints; the [provider contract](./docs/providers/architecture.md#central-model-and-effort-selection)
owns central model/effort setup. R10a/R10b above own delivery and qualification,
including unavailable-AI/manual-recovery behavior. This plan does not authorize
new packages, provider calls or production activation.

## Later boundaries, not prerequisites for the first portfolio journey

- **Team and independent Control Nodes:** verified owner/device identity precedes
  grants and machine enrollment; full invitations, roles, per-user Project grants
  and per-client context then precede cross-domain client pairing. Keep separate
  connections, secure credentials, epochs and caches per Control Node. Never
  federate authority or retarget an open command on Node switch. Preserve legacy
  execution `workspace_*` identities through the R1b Execution Environment
  naming migration. See [bootstrap canary](./docs/team-workspaces-and-control-nodes.md).
- **Inventory/configuration and attachment TUI:** finish missing contract parity
  for admitted versioned inventory/configuration and Session attachments using
  existing owners; no separate terminal backend or dashboard prerequisite.
- **A2A/external brains/backends:** preserve one durable internal task/session
  lineage for each accepted A2A task. MCP supplies bounded tools/context, not
  orchestration truth. Codex/Claude brains use public CLI/SDK operations and
  explicit grants; being a brain does not add its worker backend. Vendor worker
  backends are the separately approved v1 slices above.
- **Presentation:** accessible lists/search/inbox and the connected Project
  journey precede scale-oriented 2D topology and optional 3D. Reuse the shared
  Expo/Tauri client; web export remains internal, not a standalone product.
  Native mobile follows Desktop with real secure-storage/audio/pairing evidence.

## Distribution: channels, CI/CD, updates and compatibility

Design: [Release, update and compatibility](./docs/release.md). Publishing stays
in canary mode until the owner turns a channel on; every stage below builds and
tests all channels. Each stage ships on its own.

| Stage | Deliverable                                                                                                                                                                                                                                                                                                                                                                                                          | Status                                                                      |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| RL0   | Fix the canary pipeline (unknown `--mode` option, version mismatch, agent identity pinned before the version rewrite); per-platform Node packages (`darwin-arm64`, `linux-x64`) built once and tested as tarballs; clean-install and upgrade-from-published smoke tests on macOS and Linux                                                                                                                           | Next                                                                        |
| RL1   | `version.txt` lockstep version; versions, changelog, tags and GitHub releases computed from Conventional Commits; channel from version suffix; scheduled nightly (6-hour minimum, green `main` only); next and stable promotion workflows wired but disabled by a repository variable; fast CI (cached pnpm store and Turborepo cache, affected-only pull requests, sharded tests, macOS and Linux native-host jobs) | Next                                                                        |
| RL2   | `node.hello` handshake in protocol, SDK, Node, CLI and desktop; Node reports version, channel and commit; tolerant response readers; operation-registry diff check in CI; skew policy and `protocol_incompatible` errors naming the side that is behind                                                                                                                                                              | Next                                                                        |
| RL3   | One home `~/.maia` with versions inside (`versions/<v>`, `current`, profiles, `run/`) and an automatic, backed-up migration from the split state, observability and runtime directories; one installer for macOS and Linux (private pinned runtime, LaunchAgent or systemd user unit pinned to an exact version, cgroup delegation); `maia remote install <host>` over SSH                                           | Next; the Linux process host it needs is done (source candidate)            |
| RL4   | Update checks in the Node, notices in the CLI; `maia update` (side-by-side install, preflight, drain, backup, switch, restart, verify, rollback, receipt); `auto`/`notify`/`off` policies; `maia node update --host` for remote Nodes                                                                                                                                                                                | Dependent on RL0–RL3                                                        |
| RL5   | Desktop: signed Tauri updater with one feed per channel, Node update from the app                                                                                                                                                                                                                                                                                                                                    | Dependent on RL1 and the owner's signing identities and public release host |

## Release and dogfood gates

Run the applicable owning tests and the repository release gates:

```sh
pnpm check:quality
pnpm test
```

The [dogfood specification](./docs/clients/portfolio-dogfood.md) defines fixtures,
expected outcomes, faults, artifact capture, safety and cleanup for DF-00–DF-21.
Do not claim those suites ran merely because this plan or generic tests pass.

Every delivered story requires registry/SDK/Node/built-CLI agreement, failure-path
checks, and independent current-target review. UI/voice stories also require
rendered interaction and connected native evidence. Record blocked checks,
unsupported hosts, unavailable providers and skipped manual gates separately.

The Pi-replacement milestone also requires the R11 action manifest fully accounted
for, reversible cutover and independent user sign-off; source directory names or
passing read-only tests cannot establish behavioral parity. The scaled master-VPS
Desktop claim separately requires DF-20/21 on qualified hosts.

The portfolio release requires complete text-only and voice/text-switching
journeys in every Session kind, plus manual and voice portfolio control across at
least two Workspaces, multiple Projects, local capacity and two remote hosts;
inspection/steering/cancellation; library and reviewed outputs; budget denial;
stale/ambiguous target handling; disconnect/restart and receipt reconciliation.
Read-only remote qualification alone cannot pass the coding journey.

Preserve migration backups and rollback tests, packed provenance/notices,
clean-host install/update recovery, redacted evidence and absence of leaked
secrets. No screenshot, narrative summary, zero-exit launcher, optional evaluator
score or timer-only run can certify completion. Promote status only for the
exact tested capability/platform and retain the evidence outside disposable
profiles; cleanup must not touch a developer's repositories or live Node.

## Authoritative implementation owners

- [Source organization and architecture remediation](./docs/source-organization.md).
- [Protocol contracts](./docs/reference/contracts.md) and [CLI grammar](./docs/reference/cli.md).
- [Node](./docs/maia-node/architecture.md), [Swarm](./docs/maia-swarm/architecture.md), [Agent](./docs/maia-agent/architecture.md).
- [Providers](./docs/providers/architecture.md), [operations/security/recovery](./docs/operations.md), [security policy](./SECURITY.md).
- [Client architecture](./docs/clients/architecture.md), [Workspace interaction details](./docs/clients/workspace-project-stories.md).

Update the owning specification when a slice freezes a contract; do not maintain
competing schemas, operation names or lifecycle definitions in this roadmap.
