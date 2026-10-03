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

**Swarm fast track (owner priority, 2 October 2026).** Pilot swarms of Codex,
Claude Code (Agent SDK), Pi and Maia agent workers through Maia, on the local
Node and on remote Nodes, as soon as possible. This track goes before the
remaining R0b migrations of `packages/agent` and `services/node`; new and touched
code is Effect-first anyway, because the R0b gates reject any new gap.

1. **Local swarm, in parallel:** S5 coding workers (write access in a worktree per
   Session, `session diff`, `session archive`); S23 Pi and Maia agent as
   executors; S18a worker credentials and S18b fan-out guards; S24 gateway
   Connections.
2. **Local swarm, then:** S19 Run ledger and S12b `maia session attach`, then the
   S22 swarm Skills that drive them from Claude Code or Codex.
3. **Remote Nodes, in parallel with step 1:** S10 install and service automation
   and a minimal S14 (`maia node install <host>` over SSH, the SSH stdio bridge, CLI
   and MCP `--node <name>`). Each Node signs in its own accounts; credentials are
   never copied between Nodes. SSH first; Tailscale stays optional reachability.
4. **Evaluate S25 Pi Durable** for durable Pi sessions and workers under Node
   authority before adopting it.

| Slice | Deliverable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SP    | Vendor protocol, sandbox read-scope and subscription-billing spike                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Done (evidence in the decision record)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| S2a   | Connection records: `connection create/list/show/login/enable/disable`; explicit account required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Done (source candidate)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| S3    | Codex executor Session (read-only profile) in a Maia worktree; per-Connection slots; typed usage limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Done (source candidate; dogfooded limit, recovery, MCP containment). Reliability pass (3 Oct 2026, [D-090](./docs/decisions.md#d-090)): a slow launch no longer locks out Codex, a crash frees it once the recorded tree is gone (macOS: group empty; [D-098](./docs/decisions.md#d-098)); otherwise a person ends leftovers and runs `integration remove`, `plan`, `apply`; failed Sessions and turns say why, Maia gives up on a turn 30 s after a Codex retry notice without progress or at once on a refused credential, and a custom-provider Codex stays signed in                     |
| S3b   | `session observe`: live turn, native activity, idle/stall health and process usage per Session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Done (source candidate)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| S4a   | `turn wait`, `session stop`/`resume`, compact digests, `maia-orchestration` Skill for Claude Code and Codex                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Done: wait, stop, resume, and one `maia` plugin (Skill and `maia mcp`) that Claude Code and Codex 0.160+ install; [usability audit](./docs/maia-swarm/usability-audit.md) and its MCP budget test                                                                                                                                                                                                                                                                                                                                                                                            |
| S4c   | `maia mcp`: coordinator tools generated from the protocol registry, no human-only operation except `turn.send`, stdio for the plugin and Codex; the same server over SSH reaches another host's Node                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Done locally (20 tools; a headless Claude Code ran a two-worker fan-out through MCP alone); the Linux process host now exists as a source candidate, so SSH reach waits on vendor approval and a worker run on the VPS                                                                                                                                                                                                                                                                                                                                                                       |
| S3c   | Desktop Session list with live runtime state, pushed from `observe.events` through the native relay                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Done (source candidate; Node-side push verified; in-window visual check pending)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| S6    | Claude executor Session through the Agent SDK with a fixed read-only tool policy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Done (source candidate; dogfooded containment, recovery, stop and resume)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| S1    | External-coordinator principal with an allow list; only humans answer or confirm. [Spec](#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Done (source candidate, D-086): `maia mcp` is the coordinator principal; the Node refuses it every non-coordinator operation with `role_denied`; follow-up (D-092): bind external-coordinator Project grants at MCP start and scope Session lists before pagination                                                                                                                                                                                                                                                                                                                          |
| S4b   | Question/answer loop and live tool approvals. [Spec](#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Done (source candidate, D-086): Codex and Claude Code coding workers ask a person; one real Codex run approved through the CLI; no real Claude run                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| S2    | Grants per Workspace/Project and `connectionPool` single/rotate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Dependent on S2a                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| S5    | Coding workers: write profile and Claude Bash sandbox; worktree per Session from a base ref, running the Project's setup command and copying the git-ignored files it lists; `session diff [--stat]`; `session archive` with a worktree cleanup proof (branch kept) and pruning of archived worktrees; integration only after a person confirms. [Spec](#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Done (source candidate; Codex `maia-write` qualified on macOS against decoys, with `node`, `git status` and questions verified in a real Codex 0.160 run (D-101); the Claude Bash sandbox has no real-run evidence; Nodes refuse the Project setup command outside tests until a person approves an authority for it)                                                                                                                                                                                                                                                                        |
| S7    | Hundreds of concurrent Sessions across accounts and hosts; raise the Node cap (8 today) and per-account caps (2 by default, at most 16) from measurements; on Linux, first keep a worker from changing the modes of shared or sibling cgroup control files (review finding F1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Dependent on S2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| S8    | Decision layer: a Node-owned evaluation operation (Jev through the Gateway, or a Codex/ChatGPT-account Session) that Skills call to split, classify, route and score                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Dependent on R10a; dependency, Gateway key and paid-call approval                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| S9    | Mac Control Node plus Master VPS execution, driven from Claude Code and the desktop app, dogfooded end to end                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Dependent on a Linux native process host (cgroup v2), then MN0–MN3; first step is an independent VPS Node reached over SSH MCP                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| S10   | Autonomous remote execution node: given SSH access, `maia` (or an agent through the Skill) probes the host, installs a pinned private runtime and the Linux process host, registers a user service and enrolls it, with no manual steps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Source candidate: `maia-node remote` probe, install, rollback and uninstall over SSH (pinned runtime, systemd user unit with Delegate=yes, manifest-scoped uninstall), checked on the VPS; the release ships the `maia` CLI worker MCP launches ([D-112](./docs/decisions.md#d-112)); enrollment on MN1                                                                                                                                                                                                                                                                                      |
| S11   | Discovery and adoption: list existing Claude Code and Codex sessions (metadata only: id, working directory, repository, last activity, live or ended) and Git repositories; propose Projects; adopt an ended session by resuming it under a Maia Session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Source candidate (2 Oct 2026): `discovery.sessions.list`, `session.history.read`, `session.adopt.preview/confirm`, `maia import scan`, `maia session adopt`, `adopt-confirm` and `history` ([D-078](./docs/decisions.md#d-078)); the third-party workspace importer was removed ([D-082](./docs/decisions.md#d-082)). Desktop onboarding (source candidate): the Work panel's Get started scans metadata (titles on request), registers repositories, previews and natively confirms adoption. Not built: liveness re-check at resume, one-click use of signed-in CLIs (`connection.detect`) |
| S12   | Live Session streaming and attach: S12a live lane replacing the 5-second observation poll; S12b item vocabulary, Codex adapter, `session.attach`, `maia session attach`; S12c Claude and Pi adapters; S12d Desktop timeline and pushed terminals. [Design](./docs/maia-node/architecture.md#live-session-item-stream), [spec](#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | S12a, S12b, S12c Claude done (source candidates): Codex items, delta to CLI line p95 36 ms (1 Session), 39 ms (100), ≤ 2.8 durable writes/s, catch-up p95 23 ms; Claude items p95 35 ms (1), 37 ms (100) ([D-081](./docs/decisions.md#d-081)); S12d Desktop Session timeline source candidate (native `session_attach` relay, live items, resync, Changes, archive and resume, approval answers; fixture-proven, real Desktop run pending); next: pushed terminals, Pi (paused)                                                                                                              |
| S13   | Single harness configurator: `config.resolve`, `plan`, `apply`, `drift`, `import`; adapters for Claude Code, Codex, Pi and Cursor; Skills through the pinned `skills` CLI; `.agents/skills` fallback in trusted Projects; per-Node application with drift reports. [Design](./docs/maia-node/harness-configuration.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Next: wave 4; the `skills` CLI pin (1.7.0) is recorded, and worker Skills bypass it ([worker Skill at launch](./docs/maia-node/harness-configuration.md#worker-skill-at-launch))                                                                                                                                                                                                                                                                                                                                                                                                             |
| S14   | Fleet in minutes: `maia node install <host>` over SSH installs the pinned runtime and service (RL3), the `node.hello` handshake (RL2) checks compatibility, an SSH stdio bridge carries requests and S12 streams, and the CLI, MCP and Desktop address several Nodes; the caller chooses the Node for each Session, reading capacity from S15 (placement policy lives in Skills)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Source candidate: `maia node add \| list \| remove`, CLI and MCP `--node` over the SDK's SSH bridge, pinned executors; run on the VPS ([D-080](./docs/decisions.md#d-080)); Desktop addresses registered Nodes over the same bridge with a Node label, filter and per-Node New Session, polling them every 15 s ([D-088](./docs/decisions.md#d-088)); next: RL2, S12 streams over the bridge                                                                                                                                                                                                 |
| S15   | Host and agent observability: machine CPU, memory, disk, temporary directory and processes; per-agent metrics and disk use; `maia port list` joining listening sockets, process trees and leases; admission refuses new Sessions past stated thresholds. [Spec](#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Next: wave 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| S16   | Leases: one advisory table with kinds `port` (Node allocation, stable preferred port, connect and bind probes) and `lock` (exact keys); release on owner cleanup, TTL and Node epoch; `MAIA_SESSION_ID`, `MAIA_WORKSPACE_SLUG`, `MAIA_PORT` and `MAIA_PORTS` injected; no kernel enforcement. [Design](./docs/maia-swarm/coordination.md), [spec](#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `port` kind done (source candidate): `maia port`, MCP, automatic release, `MAIA_PORTS` for Codex and Claude; next: `lock` kind, Pi injection, listener mapping (S15)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| S17   | Agent-to-agent messaging: enable the registered `session.message.send`, `session.inbox.*` and `run.inbox.*`; parent-mediated; Node-stamped sender; durable per-inbox order with cursors and receipts; peer content delivered as data, never consent. [Spec](#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Next: wave 3, after S18a                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| S18   | Roles, plugins and guards: S18a Session-bound worker credential and, on Linux, Landlock read denial of the Node runtime directory and auth file (Codex trees: `deny` entries in Codex's own profile instead, D-110); S18b guards (depth 1 by default, live children per parent, messages per minute, leases per Session); S18c Codex and Claude Code launch `maia mcp --worker` with the Session credential; the worker Skill uses role-scoped MCP tools. [Spec](#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | S18a and S18b source candidate: Linux read denial proven on a hostile target (Linux 7.0 arm64, release and ASan builds); Session lists scoped to the credential's Project (D-092); S18c source candidate (D-095): worker MCP through both vendor launch configs, unchanged sandboxes; real SQLite/loopback and vendor-fake proof                                                                                                                                                                                                                                                             |
| S19   | Run ledger over executor Sessions: `run.ledger.*` drives Codex and Claude Code Sessions as dispatches; `run ledger task list --ready`; `run ledger task settle` with outcome, Session, turn and evidence; three failed dispatches stop a task; `session observe` gains an `attention` value. [Spec](#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Source candidate: 20-task graph on fake Codex and Claude Code executors in 1.8 s (21 dispatches); coordinator restart before the first dispatch and mid-run (a lost dispatch replayed) rebuilt from the ledger and `session list`. Pending: Linux VPS run, task reopen, local-v1 convergence (below)                                                                                                                                                                                                                                                                                         |
| S20   | Emergency hold and kill switches: hold and release of one exact Project, Connection, Node or capability, and `capability.revoke`; new work rejected at once, running work fenced at the next safe edge; receipts and events. [Design](./docs/operations.md#capability-enablement-and-kill-switches), [spec](#swarm-coordination-slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Projects and accounts done (source candidate, schema v44): `maia hold`, `held` admission errors (p95 ≤ 3.3 ms over HTTP), `stop` holds end runtimes; next: Node and capability targets, `capability.revoke`                                                                                                                                                                                                                                                                                                                                                                                  |
| S21   | Process registry: `maia process start`, `list`, `logs`, `stop` projecting the specified `execution.process.*` contract; processes tied to their Session, a port lease taken automatically, bounded logs; an agent stops only its own processes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Later                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| S22   | Skills catalog: orchestrator `maia-orchestration`, `maia-swarm-plan`, `maia-swarm-supervise`, `maia-swarm-review`; worker `maia-worker`, `maia-worker-review`; each with at least three evaluation scenarios and measured outcomes. [Design](./docs/maia-swarm/coordination.md#skills)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Source candidate: `maia-worker` injected into every coding Session at launch (a worktree copy, given to Codex as developer instructions per [D-105](./docs/decisions.md#d-105), which `connection detect` and `maia doctor` check the installed Codex still honours; a launch plugin for Claude Code), checked against worker MCP tools, with a per-Project opt-out; S18c wires `maia mcp --worker` into both vendor launch configs; next: the other Skills and evaluation scenarios, wave 4                                                                                                 |
| S23   | Pi and Maia agent as swarm executors: `session create --executor pi\|maia-agent` on Pi 1.0.0 (D-067), with model providers from `maia login`, the D-067 extension-safety proof and credential leasing, observed and stopped like Codex and Claude Code Sessions; `session.spawn` already names both harnesses. The managed worker runs the full kernel today (Pi's default tools plus the safety, task, goal and process extensions; the Node never sets `toolProjection`), so the executor declares an exact tool projection per Session, and third-party Pi harnesses join only through a digest-pinned admission record, the exact launch environment and a runtime extension check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Next: wave A of [executor harnesses](#executor-harnesses-and-agent-workflow) (un-paused 2 Oct 2026, scheduled beside S26–S30); S24 gateway follow-up after it                                                                                                                                                                                                                                                                                                                                                                                                                                |
| S24   | Gateway Connections: Connection kind `gateway` with a validated base URL and an API key in an owner-only file in its Node root (never in `.maia`, the database, receipts, logs or argv); `maia login gateway --api-key-stdin`, `maia connection models` (MCP `connection_models_list`), `session create --connection <gateway> --executor <kind> [--model <id>]`. Claude Code gets `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_MODEL`; Codex a `maia-gateway` `model_provider` through `-c` overrides on an empty per-Session `CODEX_HOME`, the key in `MAIA_GATEWAY_API_KEY`. Quotas stay with the gateway; the Node keeps Session caps, holds and receipts. API-key gateways first (Vercel AI Gateway); a subscription proxy such as Tool7 may breach provider terms, so the owner decides per gateway ([decision](docs/decisions.md#d-071)). Tests use a real loopback gateway. Follow-up: Pi and Maia agent on a gateway, after S23                                                                                                                                                                                                                                                                                                                 | Done for Claude Code and Codex (source candidate); Pi and Maia agent follow-up                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| S25   | Pi Durable evaluation, done 2 October 2026: wait. `@earendil-works/pi-durable` is a separate agent kernel (its own extensions, task scheduler and store, re-sending model requests after a crash, retries and background compaction by default), not a durability layer for `pi-coding-agent`; `pi-server`/`pi-protocol`/`pi-client` are source-only and unauthenticated; the SQLite session backends were deleted upstream; `@ai-sdk/harness-pi` runs an older Pi in process. Instead, AG3a rebuilds the managed worker's Pi context from Node-owned structured items after S12b (with S12c): at least 20 fixture Sessions rebuilt to the last completed turn, 50 forced kills per generation phase with every turn settled once and no duplicate events or replayed tool effects, D-067 lists unchanged, no secrets or hidden reasoning in rebuilt history, p95 ≤ 50 ms for 200 items. Revisit when `pi-coding-agent` ships on `pi-durable` through npm, leaves Experimental and keeps its schema for 2+ releases                                                                                                                                                                                                                                                           | Evaluated: wait; AG3a after S12b                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| DP1   | Desktop daily-driver foundation (source candidate, 2 October 2026): 73 Node operations exposed through feature descriptors and one `node_request` bridge, native macOS confirmation for consequential and destructive requests, Node detection or a supervised `maia-node --desktop` child (owned children drain on quit, signals or host crash through a private parent pipe; attached Nodes stay running), named profiles and an unsigned local `.app` ([Desktop README](./apps/desktop/README.md), [D-076](./docs/decisions.md#d-076)). Next: the cockpit (P1.4–P1.5), a Linux dialog and the visual qualification of the sheet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| S44   | SDK-first client parity, phase 1 (source candidate, 3 October 2026): `@maiaos/sdk` gains `planSessionCreation`, `createSessions` (task lines to running Sessions with a first turn; a retry replays unsettled items with the same command IDs; each outcome carries its steps' receipts and a failed step's command ID), `awaitSessionRunning`, `classifyClientError` returning one `MaiaError` and `watchNodeChanges` over a cursor-resuming `StreamRelay`; `session.list` lists the whole Node with `states` and `attention` filters and each listed Session's attention value; the CLI adds `session create --message\|--prompt-stdin\|--from-file`, `session list --all [--state] [--attention]` and `session start --wait`. Next: client-core switches to these and drops its own creation, attention and per-Project fan-out ([D-083](./docs/decisions.md#d-083))                                                                                                                                                                                                                                                                                                                                                                                                       |
| S45   | Use the installed CLIs as they are: `connection.detect` (MCP `connection_detect`) reads each installed Claude Code and Codex CLI's path, version and sign-in on the Node without reading a credential; `maia setup` (`connection.system.preview/confirm`, Desktop native sheet) makes each usable one a system-default Connection with an approved executable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Source candidate (3 Oct 2026, [D-084](./docs/decisions.md#d-084)): a Codex turn ran through the owner's `tool6` provider. Claude endpoint skips now suggest explicit gateway registration through the shared detect/setup result. Not built: system-default Claude Sessions with a `settings.json` endpoint (needs a containment decision), Codex `env_key` endpoints, approval of a CLI off the Node's PATH                                                                                                                                                                              |
| CLI1  | CLI command tree, slice 1: one tree of feature fragments authors every command once (usage, availability, operations, kind, summary, example), checked leaf by leaf against the protocol inventory; `-h`/`--help` on every node, `maia help --json` with the whole tree and the agent contract, usage errors with usage and hint, global options anywhere before `--`. Slice 2: scope-first paths as a clean break with "did you mean", two-phase leaves (`--dry-run`, `--confirm-stdin`, a y/N prompt only at a terminal), `MAIA_PROFILE`/`MAIA_NODE`/`MAIA_NO_INPUT`, durations, `doctor`, `completion`, dispatch from the tree with leaf-owned formatters. Slice 3: every resource argument takes an ID, an ID prefix or a unique name or Session title, resolved by the Node's `reference.resolve` before the command sends exact IDs (ambiguity lists candidates); a missing required `--project`/`--workspace` comes from the current folder (the Node maps the path), then the selected Workspace; JSON gains `resolved`; Session titles (`session create --title`, first line of the first turn, `session rename`); list leaves print plain header tables; the SDK's typed `call` serves descriptor-bound operations. Next: `--schema`, the worker-credential default | Source candidate (3 Oct 2026, [D-103](./docs/decisions.md#d-103), [D-106](./docs/decisions.md#d-106), [D-107](./docs/decisions.md#d-107)); Node follow-ups ([D-108](./docs/decisions.md#d-108)): turns report model calls, `saturated` names admission or account, setup repeats the cap, `turn_failed` attention                                                                                                                                                                                                                                                                            |
| S46   | Composer dictation (3 Oct 2026): a microphone in the Session composer and the task dock turns speech into draft text with macOS on-device recognition (no server fallback, no audio kept), `mod+shift+D` to start or stop, Escape to cancel, and a system/English/French toggle. Platform input like the keyboard: no Node operation, SDK or CLI surface; the text leaves through the dock's own send ([D-089](./docs/decisions.md#d-089))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Source candidate; headless renderer and Rust tests pass; live dictation fixture verified by the owner; in-window check pending                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### Swarm coordination slices

Design: [swarm coordination](./docs/maia-swarm/coordination.md). Every slice
follows protocol → SDK → Node → CLI → MCP, ships with contract tests for each
operation, failure-path and restart tests, and records measured numbers in its
completion note. A target that is not met blocks completion; it is not
waived. Measurements run on the developer Mac and on the Linux VPS unless the
slice says otherwise.

| Wave | Slices (parallel within a wave)                                                             |
| ---- | ------------------------------------------------------------------------------------------- |
| 1    | S16 `port` kind, S12a live lane, S20 emergency hold                                         |
| 2    | S16 `lock` kind, S12b attach with the Codex adapter, S18a worker credential, S19 Run ledger |
| 3    | S17 messaging, S18b guards, S12c Claude and Pi adapters, S15 observability                  |
| 4    | S13 configurator, S18c plugins, S22 Skills, S12d Desktop, S5 isolation and review           |
| 5    | S14 fleet, S21 process registry, S7 scale qualification                                     |

**S12a live lane.** Replace the 5-second idle re-check of `observe.events`
with an in-memory notification at commit. Acceptance: change-to-client
latency p95 under 50 ms locally (today up to 5 s when idle), measured by a test
that commits events at random idle intervals; no lost or duplicated record
across 10,000 events and reconnects; idle CPU of the Node unchanged within
measurement noise.

**S12b attach.** Item vocabulary in protocol; Codex adapter keeping deltas,
proven by recorded fixtures; per-Session ingest with live and durable lanes;
`session.attach` (subscribe, replay or snapshot, `synchronized`, epoch); SDK
`attachSession`; one `client-core` reducer; `maia session attach`. Acceptance:
harness delta to rendered CLI line p95 under 100 ms locally at 1 and 100
streaming Sessions (synthetic harness); at most 3 durable writes per second
per streaming Session; attach catch-up of 1,000 records under 150 ms (the test gates median CPU work, with a 2 s wall-clock guard, so machine load cannot flake it); a slow
subscriber gets `resync` without slowing others. Done 2 October 2026 (source candidate,
D-077): measured p95 36.0 ms at 1 and 39.3 ms at 100 Sessions, at most 2.78
durable writes per second per Session, catch-up p95 22.9 ms, and a stalled
subscriber got `resync` while another viewer kept p95 36.1 ms
([measurements](./services/node/README.md#development)). Follow-up S12r:
purge a Session's stream records when it is archived (S5) and after an age
limit, and decide the retention default; records keep command output and
paths unredacted until then (D-077 accepted risk).

**S12c adapters.** Claude Code and Pi adapters onto the S12b vocabulary, with
the same lanes, bounds and ordering check. Acceptance: fixtures prove each
mapping, no hidden reasoning in any record, and the S12b latency test passes
at 1 and 100 Sessions through the adapter. Claude Code done 2 October 2026
(source candidate, D-081): synthetic Agent SDK fixtures prove the text,
thinking-marker, tool, Bash, edit, usage, error, refusal and interrupt
mapping; thinking text, signatures and redacted thinking never reach a
viewer or `session_stream_records`, and an unreadable frame cannot wedge a
turn; delta to CLI line p95 34.6 ms at 1 and 37.2 ms at
100 Sessions. Pi waits for S23.

**S16 leases.** Acceptance: no port granted twice under 50 concurrent
acquirers; a port held by another process on 127.0.0.1, `::1` or a wildcard
address is never granted (macOS and Linux); acquire p95 under 10 ms; release
within 1 s of the owner Session's cleanup proof; expiry and restart
reconciliation under a test clock; `lock` contention returns the holder and
`--wait` returns within its bound.

**S20 emergency hold.** Acceptance: a hold rejects new Session, turn and
dispatch admissions for its exact target within 100 ms; running work on the
target is fenced within 2 s at the next safe edge with typed outcomes; release
restores admission; preview, confirmation, receipt and event for each hold;
no `all` target.

**S18a worker credential.** Acceptance: a worker Session reaches the Node only
with its own Session-bound credential; on Linux a worker cannot read the Node
runtime directory or the auth file (test with a hostile target); on macOS the
limitation is stated; a worker request outside its role fails with a typed
error.

**S18b guards.** Acceptance: depth, live children, messages per minute and
leases per Session each trip with a typed error naming the limit; defaults
configurable per Project; a fan-out test of 100 attempted children stops at
the limit with no partial Sessions.

**S18a and S18b completion note (source candidate, 2 October 2026).** Each
Codex or Claude Code launch mints a 32-byte credential, keeps its SHA-256
digest, and passes it with the Node origin as `MAIA_SESSION_CREDENTIAL` and
`MAIA_NODE_ORIGIN` in the launch allow-list, never in argv; the discovery
app-server gets none. `Authorization: Maia-Session` resolves to the Session
principal while the Session holds a runtime slot and the credential is
unexpired (24 h); the launch scope revokes its own credential when it
closes, a relaunch replaces it and Node start revokes all. A `worker` reaches
`node.status`, `context.show` and its own `port.lease.*`; an `orchestrator`
also `project.guard.show` for its own Project and `session.create` of
children in its own Workspace; anything else is `role_denied` (HTTP 403)
before any handler. On Linux the helper denies worker trees file reads
beneath the runtime directory and the auth file: the hostile target's seven
paths (direct, hard link, symbolic link, O_PATH reopen, rename out,
`/proc/self/root`) all fail, mask 0, while the `origin/main` helper lets all
seven through (mask 127); a denied path under a sticky directory such as
`/tmp` fails the launch, and files created later directly in an ancestor
such as `$HOME` are unreadable (pinned by the host checks, 21 scenarios).
macOS and the Pi workers (S23, not yet executors) have no such denial (stated in
[vendor executors](./docs/maia-swarm/external-executors.md#session-bound-worker-credential)).
Guards run inside the write transaction that creates, sends or leases, with
`guard_depth_exceeded`, `guard_live_children_exceeded`,
`guard_messages_per_minute_exceeded` and `guard_leases_per_session_exceeded`;
a person changes a Project's limits with `project.guard.preview` and
`project.guard.confirm` (one-time proof, compare-and-set, receipt). 100
concurrent child creates with a limit of 8 gave 8 complete Sessions and 92
`guard_live_children_exceeded`, with no Session missing its lineage, mailbox
or receipt, and a second process committing a child while a create waited
for the write lock tripped the in-transaction guard. Coding workers now reach the Node through S18c worker MCP. Gaps:
reading workers have no MCP, `session.spawn` (the Pi path, S23) is not
guarded, and Session messaging stays with S17.

**S18c completion note (source candidate, 3 October 2026,
[D-095](./docs/decisions.md#d-095)).** Coding Codex and Claude Code Sessions
receive `maia_worker` in their launch config. The vendor starts
`maia mcp --worker` outside the tool sandbox, with the Session environment
and no secret in argv. The catalog derives exactly from the worker role,
including `session.list` scoped to its Project (D-092); missing, expired and revoked credentials fail closed. Real SQLite/loopback
MCP tests and vendor fakes cover allowed calls, refused operations and launch
configuration. No real vendor model run has verified S18c yet. A dogfood
follow-up keeps the launch working on a stock macOS PATH: missing entries and
dangling links count as absent unless the worker or another user could create
them, refusals name the PATH entry, and `session_list` defaults its cursor and
page size. A hardening follow-up ([D-104](./docs/decisions.md#d-104)) checks
every link hop and ancestor, refuses world-writable `maia` and `node` files,
and skips unsearchable, looping and other-user-redirectable entries.

**S1 and S4b completion note (source candidate, 3 October 2026,
[D-086](./docs/decisions.md#d-086)).** `maia mcp` sends the operator's bearer
with `x-maia-principal: coordinator`; the Node admits the coordinator tool
operations for it and answers every other one, `approval.respond`,
interaction answers and every confirmation included, with `role_denied`
before any handler (HTTP tests: a coordinator's answer and an interaction
answer refused, a person's answer reaching the handler, a mark with another
value, twice or beside a Session credential refused). A coding Codex Session
asks its questions (escalations are refused up front, D-101) and a coding
Claude Code Session's guard holds a read or edit outside its worktree and
AskUserQuestion; the Node keeps
each request (`approval.list`, `show`, `respond`, migration 54) bound to its
Session, turn and a digest of the exact command, patch, tool call or
question, shows it as an `approval_request` item and `approval_pending` or
`question` attention, and resumes the worker with a person's decision.
Expiry (10 minutes), a stop, a turn's end and a Node restart deny with a Node
receipt. Fakes cover approve, approve for the Session, deny, answer,
expiry, stop and turn end while pending, replay and a changed digest. One
real Codex 0.160 coding Session asked to write outside its worktree; `maia
approve` at a terminal approved it, the file was written and the turn
completed; a second request (a network call) was approved but DNS stayed
denied (network approvals are not mapped). Gaps: no real Claude Code run, no
Project-wide "ask for everything" option, the coordinator mark is not carried
over `--node`, and a program driving a pseudo-terminal passes the CLI's
terminal check.

**S19 Run ledger.** Acceptance: a 20-task graph runs to completion over
executor Sessions; `--ready` lists exactly the unblocked tasks; settle records
outcome and evidence; a coordinator restarted mid-run rebuilds its state from
the ledger and the Node's Session list; three failed dispatches stop a task; `attention` values match
Session states in tests.

**S19 follow-up: one Run storage.** The Run ledger has its own tables beside
the local-v1 terminal Run ([decision](./docs/decisions.md#d-073)). Converge
the local-v1 Run onto the ledger or retire it; the owner decides. Its
consumers today: the CLI `run` commands and compact output
(`apps/cli/src/orchestration`), the Desktop terminal bridge's reviewed
`run.*` methods (`apps/desktop/src-tauri/src/terminal_bridge.rs`), the Node
admin monitor reads (`services/node/src/admin-monitor`), execution attempt
placements and relocations, and the S17 `run.inbox` and `run.question`
operations.

**S17 messaging.** Acceptance: delivery p95 under 100 ms locally; per-inbox
order kept over 10,000 messages; idempotent send by command id; the sender is
Node-stamped and cannot be forged by message content; delivery to a busy
target queues as turn input through its adapter.

**S15 observability.** Acceptance: sampling at 1 Hz costs under 1% of one CPU
core; `maia port list` attributes listeners started by Sessions to the right
Session on macOS and Linux; thresholds refuse new Sessions with the stated
reason.

**S22 Skills.** Acceptance: each Skill has at least three evaluation
scenarios run against the real CLI; the swarm Skills complete a recorded
fan-out, supervise and review scenario with N = 1, 3 and 8 workers, and the
completion note reports wall time, tokens, retries and human escalations.

**S7 scale qualification.** Acceptance: 8, 16 and 50 concurrent executor
Sessions on one Node; report Node CPU and memory, streaming latency p95,
admission latency and failure counts; the Node cap is raised only to a
measured, stable level.

## Executor harnesses and agent workflow

**Planned (owner request, 2 October 2026; S43 added 3 October 2026).** More
executor harnesses, and the agent-workflow features that make a swarm usable
every day. Nothing in this
section is a source candidate yet, and this update installs nothing. Slice IDs
continue the swarm numbering. Vendor API names were checked on 3 October 2026
in the app-server schema generated by the installed codex-cli 0.160.0 and in
the type declarations of the pinned Claude Agent SDK 0.3.285; anything else is
marked unverified.

Every slice follows protocol → `@maiaos/sdk` → Node → CLI → MCP → client-core
→ Desktop; the Deliverable column names each exposure. These rules hold for
every row:

- The Node is the only authority. It admits executors and owns queues,
  schedules, lineage, usage and receipts; agents and clients propose through
  operations.
- Each executor launches with an exact environment: an approved executable
  pinned by digest, allow-listed variables, and its own per-Session config and
  home directories. It runs under a stated containment profile. An executor
  whose containment is not qualified runs read-only, or not at all. Executors
  without a vendor sandbox rely on Maia's host containment: Linux first, macOS
  after R2's local hard-containment adapter.
- No ambient credential reads. A credential comes from a Maia Connection and
  reaches a worker only through its launch environment. It never appears in
  argv, logs, receipts or observation.
- Consequential actions follow preview → confirmation → compare-and-set and
  idempotency → receipt. Examples: admitting an executor, enabling auto-resume,
  creating a schedule, handing off a worktree, or closing another Session's
  preview. S18a roles, S18b guards, S2 grants and S20 holds bound every agent
  tool.
- Real vendor runs use Codex. Other executors are proven on recorded fixtures
  and fakes until the owner approves a real run.
- New dependencies are listed below as **needs owner approval**. None is
  installed now.

| Wave                                   | Slices (parallel within a wave, in dependency order)                                                                                                                                           |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A: usable soon, on existing primitives | S26 queue and steer, S27 auto-resume, S28 Session control MCP, S29 agent Session tools, S30 scheduled Sessions, S23 Pi and Maia agent ([swarm table](#v1-external-brain-and-vendor-executors)) |
| B: new executors                       | S31 ACP adapter, S32 ACP registry agents, S33 Cursor, S34 Othertool3 2, S35 Grok, S36 Antigravity                                                                                                |
| C: cross-cutting                       | S37 fork, S38 model or provider switch, S39 native subagent lineage, S40 Session as context, S41 `delegate_task`, S42 worktree handoff and previews                                            |
| Later                                  | S43 model gateway with an account pool (blocked on owner decisions)                                                                                                                            |

Executor coverage: Codex (S3, S5) and Claude Code (S6, S5) are source
candidates; Pi and Maia agent come with S23; Cursor with S33; Othertool3 2 with
S34; Grok with S35; Antigravity with S36; other Agent Client Protocol agents
with S31 and S32.

| Slice | Deliverable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Status                                                                         |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| S26   | Server-side turn queue and steering. The Node already keeps up to 8 pending turns per Session (`turn.queued`). Make the semantics explicit: `turn.send` mode `queue` (the default; dispatch in send order after the running turn settles) or `steer` (inject into the running turn through the executor's native steer: Codex app-server `turn/steer` with `expectedTurnId`, in codex-cli 0.160.0; Claude Code streaming input, unverified). An executor without native steer refuses with `steer_unsupported`. Add `turn.queue.list` and `turn.cancel` for a queued turn. SDK; CLI `maia session turn send --steer`, `maia session turn queue`, `maia session turn cancel`; MCP `turn_queue_list`, `turn_cancel`; client-core queue state                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Next: wave A                                                                   |
| S27   | Auto-resume at limit reset. Today `turn.send` refuses while the Connection's `limitedUntil` lies ahead. Under a confirmed per-Project policy (off by default), a send to a limited Session queues instead (S26). At `limitedUntil` the Node resumes the limited Sessions of that Connection and dispatches their queued turns, scheduled on the Effect clock, within caps (Sessions resumed per Connection per reset, attempts per Session). Events and receipts name the policy and the person who confirmed it. SDK `project.autoresume.preview`/`confirm`; `session observe` shows the wait and the reset time; CLI; MCP read; Desktop badge                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Dependent on S26                                                               |
| S28   | Complete Session control MCP. `maia mcp` already covers Session create, start, list, show, observe, events, history read, stop, resume, archive and diff, and turn send, show, wait and interrupt. Gaps: `session.search` (scoped text search over titles, prompts and S12b items, filtered by read grants before counting, cursor-paged, at most 100 results) and `session.items.read` (S12b items by cursor: the transcript without a live attach). The tools of S26, S29 and S37–S42 join as each lands. SDK; CLI `maia session search`, `maia session items`; MCP                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Next: wave A                                                                   |
| S29   | Agent Session tools: `session.rename`; `session.title.generate` (one bounded call on a named Connection over a short excerpt, or a deterministic title from the first prompt); `session.link.add`/`remove` (a pull request URL recorded as data, with no hosting side effect: PR creation stays with R5); `session.settle` with outcome `done`, `abandoned` or `needs_review` and evidence, and `session.reopen`. Role scope: a worker acts only on its own Session, an orchestrator on its children, a person on any Session they may write. Archive stays a human preview and confirmation (S5). Receipts and `session.updated` events. SDK, CLI, MCP, client-core                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Next: wave A                                                                   |
| S30   | Scheduled Sessions, the minimal part of R8 pulled forward: `schedule.create.preview`/`confirm`, `schedule.list`, `show`, `pause`, `resume` and `disable`. A cron expression and time zone (Effect's `Cron` module, no new dependency) fire one Session from a stored template (Project, executor, Connection, model, prompt) and send its first turn. No overlap: a fire is skipped while the schedule's previous Session still runs. Missed fires while the Node was down run at most once at start. Minimum interval 15 minutes; at most 20 enabled schedules per Project. Holds (S20) and guards apply. SDK; CLI `maia schedule`; MCP read; Desktop list. R8 keeps connectors and the attention inbox                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Next: wave A                                                                   |
| S31   | Generic Agent Client Protocol (ACP) executor adapter. One Effect adapter speaks ACP over stdio to an admitted agent: `session/new`, `session/prompt`, `session/update` and `session/cancel` map to Maia Session, turn, S12 items and interrupt; `session/request_permission` maps to S4b approvals and is refused until S4b lands, never auto-approved. Maia advertises no ACP client filesystem or terminal capability, so agents use their own tools inside Maia's containment. `executor.acp.catalog.list` reads one pinned registry snapshot and records its digest; Maia never scans PATH or editor configuration. `executor.acp.admit.preview`/`confirm` records the admission: registry entry, version, distribution digest, exact command, arguments and environment allow-list, auth method, containment profile. `session create --executor acp:<admission>`. SDK; CLI `maia executor acp catalog\|admit\|list`; MCP read; Desktop picker. **Needs owner approval:** an ACP client library (`@agentclientprotocol/sdk`; name and version to verify) or a small JSON-RPC client on Effect; the registry URL                                                                                                                                                                                                                                                                                                                                                                                                                                   | Dependent on S12c, owner approval and host containment (Linux first)           |
| S32   | ACP registry agents: Devin, Cline, Kimi CLI and Factory Droid (listed in the ACP registry, checked 3 October 2026), each through one S31 admission record, a recorded fixture of its ACP messages and a containment qualification against decoys (as in S5). Each signs in through `maia connection login` into its own per-Connection directory, never the user's home. No per-agent code unless a fixture shows a gap. **Needs owner approval:** each agent's executable and account                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Dependent on S31                                                               |
| S33   | Cursor through the official Cursor SDK (`@cursor/sdk`, public beta), not the CLI. Local runtime only; Cursor cloud agents run outside Node containment and stay out of scope. The SDK runs in an out-of-process Maia worker behind an Effect adapter, as Pi does. The API key is a Connection (`maia login cursor --api-key-stdin`, an owner-only file, `CURSOR_API_KEY` in the launch allow-list). SDK events map to S12 items. The SDK's local tool sandbox is unverified, so the worker runs under Maia's host containment and write access waits on a decoy qualification. SDK; CLI `session create --executor cursor`; MCP; Desktop. **Needs owner approval:** `@cursor/sdk` and Cursor API-key billing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Next: wave B, after approval                                                   |
| S34   | Othertool3 2. One `othertool3 serve` per Session on a Node-leased loopback port (S16), with a per-Session server password and per-Session config and data directories. Maia calls the pinned V2 HTTP API (OpenAPI 3.1) through Effect `HttpClient`, so no client package is needed, and maps its event stream to S12 items. Maia's items are the durable record (whether the Othertool3 2 server persists events is unverified). Models come from a Maia Connection, an S24 gateway first. Host containment, Linux first. SDK; CLI `session create --executor othertool3`; MCP; Desktop. **Needs owner approval:** the `@othertool3/cli` 2.x executable, admitted by digest; `@othertool3/client` only if `HttpClient` against the spec falls short                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Dependent on S12c and owner approval                                           |
| S35   | Grok. The ACP registry lists a `grok-build` entry. If xAI publishes it (unverified), Grok joins through one S31 admission record, as in S32. Otherwise a spike names an official headless surface (CLI, SDK or ACP) before any adapter. **Needs owner approval:** the executable and account                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Dependent on S31 and publisher verification                                    |
| S36   | Antigravity. The ACP registry lists an `antigravity-acp` entry. If Google publishes it (unverified), Antigravity joins through one S31 admission record. Otherwise a spike names an official headless surface first; without one the slice is blocked. **Needs owner approval:** the executable and account                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Dependent on S31 and publisher verification                                    |
| S37   | Session fork from a turn: `session.fork` (source Session, turn, optional Connection) creates a child Session that records its lineage (source Session and turn). It uses native fork where it exists: Codex app-server `thread/fork` with `lastTurnId` (in codex-cli 0.160.0) and the Claude Agent SDK `forkSession` option with `resumeSessionAt` (in 0.3.285). Othertool3 2's `parent_session_id` and every other executor are unverified, so they fork by seeding a new native session from Node-owned S12b items up to the turn (the AG3a mechanism). A write Session's fork gets a new worktree branched from the source worktree's current commit; files are not rewound to the turn, and the result says so. SDK; CLI `maia session fork`; MCP `session_fork`; Desktop "fork from here"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Dependent on S12c and AG3a                                                     |
| S38   | Switch model or provider mid-Session: `session.model.set` takes effect at the next turn. Same vendor: a native switch (Codex `turn/start` `model`, Claude Agent SDK `setModel`, both in the installed versions). Another vendor or Connection: the Node starts a new native runtime generation of the same Maia Session, seeded from S12b items (as AG3a), keeps the earlier native session ID in history and records an event and a receipt. SDK; CLI `maia session model set`; MCP; Desktop picker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Dependent on S37's seeding and AG3a                                            |
| S39   | Native subagents as child Sessions. Map Claude Code Task subagents (`task_started` messages, `parent_tool_use_id`, `agent_id`) and Codex sub-agent threads (`SubAgentSource` `thread_spawn` with `parentThreadId`, collab agent tool calls) into S12 items and read-only child Session records with model, status and history. `session list --tree` and `session.lineage.show`. The vendor owns a native child, so it is interrupted through its parent. SDK; CLI; MCP; Desktop lineage view                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Dependent on S12c                                                              |
| S40   | A Session as context: `context.attach` adds a bounded excerpt of Session B to Session A's next turn through the R1 context manifest. The excerpt is a summary or the last user and assistant messages (8 KiB by default; no tool or command output unless asked), quoted as data with its source Session and revision. Read scope is checked against the caller's grants on B, and provider-export consent is required when B lies in another Workspace. `@<session>` completion and dragging from the Session list are client-core projections of the same SDK call. SDK; CLI `maia session turn send --context-session <id>`; MCP parameter; Desktop                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Dependent on R1 context manifests                                              |
| S41   | `delegate_task` agent tool: one tool (MCP, and a Pi and Maia agent tool) that creates and starts a child Session on any admitted executor, Connection and model, sends its first turn, records it as an S19 Run ledger dispatch and returns the child to wait on. Built on `session.spawn`/`session.create`, the S18 orchestrator role, S18b guards, S2 grants and S20 holds; a child gets only the executors and Connections granted to the parent's Project. SDK; CLI `maia session delegate`; MCP `delegate_task`; Desktop lineage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Dependent on S18b guarding `session.spawn`, S19 and wave B for other executors |
| S42   | Worktree handoff and preview tools. Worktrees (S5): `session.worktree.show` (path, branch, base, changed files) and `session.worktree.handoff.preview`/`confirm` (moves an idle or stopped Session's worktree and branch to another Session of the same Project, with compare-and-set on both). Previews: `preview.list` joins S21 processes, S16 port leases and S15 listeners into Session-owned loopback URLs; `preview.close` stops the owner's process and releases its lease. An agent closes only its own previews; a person closes any after confirmation. SDK; CLI `maia session worktree`, `maia preview list\|close`; MCP; Desktop                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Dependent on S21 and S15                                                       |
| S43   | Model gateway with an account pool. The owner connects several vendor accounts (Claude Pro or Max, ChatGPT and Codex, Gemini and others), and the Node serves OpenAI-compatible `/v1/responses`, `/v1/chat/completions` and `/v1/models` and Anthropic-compatible `/v1/messages` endpoints, routing each request across the pool: round-robin or fill-first, failover on limits, resume at reset (S27). Accounts sign in, and model calls run, through Pi's official provider OAuth layer (`@earendil-works/pi-ai`, already a dependency), the Node's provider pools and credential leasing. Maia workers reach it as an S24 gateway Connection pointing at the Node; other CLIs use a revocable gateway client key. Loopback by default; tailnet exposure only through the device-authorization design for remote client access (pending; [D-056](./docs/decisions.md#d-056) holds the current pairing proposal); never Funnel. SDK; CLI `maia gateway status\|accounts\|keys`; MCP read; Desktop usage view. **Owner decisions:** (1) it changes the rule that Maia never reads, stores or proxies a vendor credential, because pooled accounts' OAuth tokens would live in the Node secret store; (2) the provider-terms risk of proxying subscriptions, accepted for the owner's current setup, decided again for this slice; (3) the exposure scope; (4) the vendor-compatible HTTP routes are a protocol extension. See also the same rule in [vendor executors](./docs/maia-swarm/external-executors.md) and [D-071](./docs/decisions.md#d-071) | Later (owner, 3 Oct 2026); blocked on owner decisions                          |

**S26 queue and steer.** Acceptance: with one turn running, 7 queued turns
(today's cap of 8 pending counts the running turn) dispatch in send order, each
exactly once, across a Node restart mid-queue; dispatch after the running
turn settles has p95 under 100 ms locally; a steer whose `expectedTurnId` no
longer runs fails with `turn_not_active` and queues nothing; an executor
without native steer returns `steer_unsupported` and never queues silently; a send
past the cap fails with a typed `turn_queue_full` error instead of today's
generic retryable conflict; cancelling a turn
that already started dispatching fails with a typed error.

**S27 auto-resume.** Acceptance, under a test clock: the limited Sessions of
one Connection resume within 5 s after `limitedUntil`, and each queued turn
dispatches once; a Connection disabled, held or limited again before the reset
resumes nothing; the per-reset cap stops the rest with a typed reason and
leaves their turns queued; a Node restart during the wait still resumes once;
without the confirmed policy nothing resumes and a send keeps today's
retryable `saturated` refusal; every resume has an event and a receipt.

**S28 Session control MCP.** Acceptance: registry parity stays at 0 findings
and the MCP budget test ([D-070](./docs/decisions.md#d-070)) still passes;
search never returns or counts a Session outside the caller's grants (tested
with a denied Workspace); search over 10,000 Sessions and 1 million items has
p95 under 200 ms on the developer Mac (SQLite FTS5, present in the bundled
`node:sqlite` of Node 24.19); item reads return at most 500 items per page and resume
exactly after their cursor.

**S29 agent Session tools.** Acceptance: a worker renaming or settling another
Session gets `role_denied` before any handler; an orchestrator reaches only its
own children; rename and settle compare-and-set on the Session revision (a
stale revision fails) and replay their receipt for a repeated command id; a
link that is not an `https` URL is refused; settle never archives, stops or
removes a worktree; a failed title generation keeps the old title and returns
a typed error.

**S30 scheduled Sessions.** Acceptance, under a test clock: a 15-minute
schedule fires exactly 4 Sessions in an hour; an overlapping fire is skipped
with a recorded event; 3 fires missed during a Node outage give at most one
catch-up; a held Project or a disabled Connection fails the fire with a typed
reason; creation without confirmation fails; an expression under the minimum
interval is refused; disabling stops future fires within one tick.

**S31 ACP adapter.** Acceptance: a fixture ACP agent completes a prompt with
streamed items, cancel and restart; a digest mismatch, an extra environment
variable or a changed argument refuses the launch; without an admission
record nothing launches; a permission request is refused before S4b and
afterwards reaches a person, never auto-approved; under containment the agent
cannot read decoys in `$HOME`, sibling worktrees or Maia's runtime directory;
the registry is fetched only by an explicit catalog read. Any real run uses a
Codex-backed ACP agent, if the owner approves one.

**S32 ACP registry agents.** Acceptance per agent: an admission record, a
recorded-fixture replay test, a decoy containment test and a login that writes
only its per-Connection directory. An agent whose sign-in needs an ambient
config file or a write to the user's home is refused with the reason stated.

**S33 Cursor.** Acceptance: fixture tests map SDK events to items, interrupt
and stop; a scan finds the API key in no argv, log, receipt or observation; a
cloud runtime request is refused; a missing key fails at create with a typed
error; a changed SDK digest or an extra launch variable refuses the launch;
vendor permission prompts are refused until S4b; write profiles are refused
until a decoy containment qualification passes.

**S34 Othertool3 2.** Acceptance: one server per Session, bound to 127.0.0.1 on
a leased port, refusing requests without its password; a server crash marks
the Session failed and resume starts it on a new lease; an OpenAPI digest that
differs from the pinned one, a changed executable digest or an extra launch
variable refuses the launch; permission prompts are refused until S4b; under
containment the server cannot read decoys in `$HOME`, sibling worktrees or
Maia's runtime directory; items survive a Node restart from Maia's store.

**S35 Grok and S36 Antigravity.** Acceptance: the publisher and distribution
are verified and recorded before admission; then each meets S32's per-agent
acceptance.

**S37 fork.** Acceptance: forking at turn 4 of a 10-turn Codex fixture gives a
child whose native history ends at turn 4 while the source is unchanged; the
Claude path is proven on a fixture with `forkSession` and `resumeSessionAt`; a
seeded fork carries no secrets or hidden reasoning (the AG3a checks); forking
from a turn still in progress is refused; lineage shows in `session show` and
survives a restart.

**S38 model or provider switch.** Acceptance: a switch takes effect at the
next turn, never mid-turn; a cross-vendor switch keeps the Maia Session ID and
records both native IDs; a failed new runtime leaves the previous one
resumable; a model outside the Connection's catalog is refused; a repeated
command id replays the receipt.

**S39 native subagent lineage.** Acceptance: Claude Code and Codex fixtures
with 3 subagents each give 3 child records with the right parent, model, status
and items; a child whose final event is lost resolves as `unknown` when the
parent completes, never `completed`; stopping a child directly is refused and
names the parent interrupt; the lineage read is bounded and cursor-paged.

**S40 Session as context.** Acceptance: attaching a Session the caller cannot
read fails and leaks no content; a cross-Workspace attach without export
consent fails; the excerpt never exceeds its bound, carries no tool output by
default and records its source Session and revision in the turn's context
manifest.

**S41 `delegate_task`.** Acceptance: 100 delegations with a live-children limit
of 8 give 8 children and 92 typed guard errors with no partial Session; a
caller without the orchestrator role gets `role_denied`; an executor or
Connection not granted to the Project is refused; each child appears once in
the Run ledger and in its parent's lineage; a held Project refuses delegation.

**S42 worktree handoff and previews.** Acceptance: a handoff from a running
Session or to another Project is refused; concurrent handoffs of one worktree
commit once; branch and files are unchanged by a handoff; `preview.list`
attributes a Session's dev server to the right Session on macOS and Linux; an
agent closing another Session's preview gets `role_denied`; closing releases
the lease within 1 s.

**S43 model gateway (later).** Acceptance sketch, not yet testable; numbers
are set when the owner decisions are made: N accounts per provider;
round-robin and fill-first routing with limit-aware failover; no token in
logs, receipts or observation; per-account usage visible; a Codex request
through the gateway completes and streams; with every account limited, a
request fails with a typed error naming the earliest reset time; a
non-loopback bind is refused without the device-authorization design; adding
an account and creating or revoking a client key go through preview,
confirmation and receipt; the HTTP routes are checked against the protocol
registry.

**Dependencies that need owner approval.** S31: an ACP client library or a
small JSON-RPC client on Effect, and the registry URL. S32, S35 and S36: each
agent's executable and account. S33: `@cursor/sdk`. S34: the `@othertool3/cli`
2.x executable, and `@othertool3/client` only if needed. S43: no new package
(`@earendil-works/pi-ai` is already present), but the owner decisions above. S26–S30 and S37–S42 need no new dependency.

## Ready-to-develop sequence

R IDs are delivery slices, PF IDs are user stories, and DF IDs are dogfood suites.
They are documentation identifiers, not new runtime resources or operation IDs.
Every row ships only its supported bounded slice; no fake success paths or empty
UI controls stand in for missing Node operations.

**R0a is the cross-cutting source-organization and remediation track below.** It
closes structural and shared-boundary gaps alongside the owning product slices;
it is not permission for a big-bang rewrite or a prerequisite to migrate every
unrelated file before delivering a bounded feature.

**R0b is the cross-cutting Effect, dependency and test-quality track below.**
Its phases run between product slices and keep every gate green.

**M0 is the continuous-measurement track below.** Every change shows its
size, speed and health deltas; regressions need a fix or an accepted reason.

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
Use explicit native/framework exceptions, never blanket source ignores. Legacy
violations stay visible in the shrink-only [baseline](./docs/source-organization.md#legacy-baseline)
until the owning migration closes; new violations fail at once.

| Phase                                            | Deliverable and owner                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Entry / exit and product mapping                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **SO0 — baseline / Next**                        | Integration and scope owners freeze current hashes, peer ownership, exports, runner discovery, budgets and existing failures. Recheck the historical audit; do not assume its nine parity findings still apply.                                                                                                                                                                                                                                                                                                   | Exact bounded scope, retained baseline and independent review path; no takeover or dirty-tree reset.                                                                                                                                                                                                                                                                                       |
| **SO1 — parity and status / Next**               | Protocol/SDK/CLI tooling closes actual registry/help drift and reconciles component status. Preserve authored request-binding checks while reducing duplicated metadata.                                                                                                                                                                                                                                                                                                                                          | Current-target parity and contract tests pass; source-present, integrated, verified and release-qualified stay distinct. R0.                                                                                                                                                                                                                                                               |
| **SO1a — tooling hardening / Next**              | Quality/ESLint, hook, build and package owners close the open [review gaps](./docs/source-organization.md#so1a--tooling-hardening-before-structural-migration); partly closed by SO1b.                                                                                                                                                                                                                                                                                                                            | SO0; reliable discovery/cache/staged checks, boundary/framework fixtures, meaningful scope review, config-policy agreement and parser guards. Independent evidence gates SO2 per affected surface.                                                                                                                                                                                         |
| **SO2 — structural pilot / Dependent per scope** | SDK owns a small unclaimed scope, then requester/client and client-core scopes. Move implementation/tests together; indexes export only; public package imports stay stable.                                                                                                                                                                                                                                                                                                                                      | SO0/SO1 plus accepted SO1a checks for the affected surface; nested tests collected, scoped checks and public artifact/import parity pass. Structural moves separate from behavior fixes.                                                                                                                                                                                                   |
| **SO1b — organization rules / Done**             | Quality tooling adds `folder-case`, `generic-file`, `folder-size` (at most 12 files), `prefix-cluster` (fewer than 4 shared prefixes), `no-stutter`, `scope-entry-imports`, `max-depth` (at most 5 levels) and `test-pairing` beside `layout`: one folder per rule with passing and failing fixtures, thresholds in one policy object, and messages that name the fix and a [policy anchor](./docs/source-organization.md#eslint-enforcement) ([decision](./docs/decisions.md#d-061)).                            | Root/client/site configs run every rule at error; a single staged file and an unreadable directory are covered; ESLint and the full-tree scan agree per rule.                                                                                                                                                                                                                              |
| **SO1c — shrink-only baseline / Done**           | One tracked baseline in `scripts/quality/lint-policy-baseline.json` records each legacy `(rule, path)` with its count. ESLint suppresses recorded counts only; `pnpm lint:policy` prints counts per rule and workspace; `audit.mjs --prune` only lowers entries.                                                                                                                                                                                                                                                  | A new violation fails lint and the tooling test; a stale or too-high entry fails until removed. Recorded 1 Oct 2026: 925 entries, 2403 occurrences.                                                                                                                                                                                                                                        |
| **SO6a — `packages/agent` / Done**               | Drop the folder prefix from extension files and name worker tests after the files they verify; exports and the bin path unchanged.                                                                                                                                                                                                                                                                                                                                                                                | Baseline 7 -> 0 entries; 66 tests in 16 files before and after; typecheck, build and public declarations unchanged.                                                                                                                                                                                                                                                                        |
| **SO6b — `packages/client-core` / Done**         | Drop the folder prefix from interaction and terminal files, merge portfolio failure tests into the scope test, and collect nested tests; export keys unchanged, two targets renamed.                                                                                                                                                                                                                                                                                                                              | Baseline 7 -> 0 entries; 68 tests before and after (14 -> 13 files); a nested sentinel that the old runner glob missed is collected.                                                                                                                                                                                                                                                       |
| **SO6c — `apps/client` and `apps/site` / Done**  | Split `features/voice` (six scopes), `features/terminal` and `features/workspace` (four each), move the design foundation to `ui/theme/`, give the error clipboard its own platform scope, drop folder prefixes in features, `platform/` and `platform/desktop`, route relative imports through scope entries and collect client tests recursively; routes and lazy chunks unchanged, the unmounted terminal client left out of the platform entry.                                                               | Baselines 162 -> 0 entries (296 occurrences) and 8 -> 0; 188 client and 52 site unit tests before and after; E2E 115 passed, 1 skipped, 1 known WebKit timeout before and after.                                                                                                                                                                                                           |
| **SO6d — `packages/protocol` / Done**            | Drop names that repeat their folder; route imports through Effect-free scope entries and private `effect-schema.ts` entries (D-062); split `execution/` into catalog, placement, relocation and worktree scopes; move shared wire primitives to `envelope/` and turn events to `session/`; split contracts per family so tests pair; give feature descriptors and the operation registry their own scopes.                                                                                                        | Baseline 135 -> 0 entries (378 -> 0 occurrences); 481 -> 483 tests (two new scope tests), names unchanged; public export names locked and identical; no export or scope entry reaches effect.                                                                                                                                                                                              |
| **SO6e — `packages/sdk` / Done**                 | Drop folder prefixes from execution, node, request, session and voice files, pair the node, client and project-workspace tests with the files they verify, and collect nested tests; export keys unchanged, two voice subpath targets renamed.                                                                                                                                                                                                                                                                    | Baseline 25 -> 0 entries (25 occurrences); 122 tests before and after (24 -> 20 files); runtime and declared exports identical per key; a nested sentinel is collected and fails the run.                                                                                                                                                                                                  |
| **SO6f — `apps/cli` / Done**                     | Route cross-scope imports through scope entries, move family output projections into `output/` sub-scopes and argument, prompt and stdin input into `command-line/input/`, load Node-backed families on demand, and pair tests with their files.                                                                                                                                                                                                                                                                  | Baseline 97 -> 0 entries; 359 -> 364 test runs (six formatter tests and a help-path guard added, two duplicate runs gone); standalone 259,256 bytes; help loads no Node client.                                                                                                                                                                                                            |
| **SO6g — `services/node` / Done**                | Split `runtime/process/resource` (contract, tree, launch, native host), `storage` (database, journal, schema, versioned migrations as `storage/migrations/v030-v039/v035.ts`), `runtime` (errors, Node API with http, observation and request), `execution` and the Session and Terminal storages; give shared lower layers their own scopes so scope entries stay acyclic; move shared fixtures to `src/testing/`; name tests after the files they verify; route every cross-scope import through a scope entry. | Baseline 484 -> 0 entries (1441 -> 0 occurrences), so the repository baseline is empty; 1930 -> 1932 tests (two new Session digest tests), names unchanged; migration registry and fresh schema identical; no import cycle; public exports and bin unchanged; `maia-node.mjs` 2,999,442 -> 3,006,730 bytes (+0.24%: 56 entry modules, and three modules that entries now load at startup). |
| **SO3 — request lifecycle / Dependent**          | SDK and client-core consolidate Effect-owned orchestration, cleanup and uncertain mutation acknowledgements behind the existing public facade.                                                                                                                                                                                                                                                                                                                                                                    | Pre/post-dispatch cancellation, timeout, malformed/correlation failures, original-key reconciliation and affected mutation regression tests. No blind replay or loss of operation-specific binding.                                                                                                                                                                                        |
| **SO4 — client isolation / Dependent**           | R1/R7 protocol/SDK/Node owners separate local focus from command authority and replace refresh-driven global voice-context eviction with owned bounded admission.                                                                                                                                                                                                                                                                                                                                                 | Two-client target/refresh races, stale/wrong-owner denial, reconnect and durable-work survival; R1b wire compatibility retained. PF/DF-28 qualifies the declared multi-client minimum.                                                                                                                                                                                                     |
| **SO5 — observation delivery / Dependent**       | Node/SDK observation owners separate commit wake-up from heartbeat, bound each observer and preserve control/worker fairness.                                                                                                                                                                                                                                                                                                                                                                                     | Event-after-empty-read regression, real replay/gap/cancel/slow-consumer tests, bounded overload and measured existing latency/DF-28 budgets. R1/R9.                                                                                                                                                                                                                                        |
| **SO6 — remaining scopes / Incremental**         | Client/CLI/protocol/agent/Node owners finish scoped migration, keep React thin and native adapters explicit, and remove obsolete internal forwarders after consumer migration.                                                                                                                                                                                                                                                                                                                                    | Per-scope contract/build/import/renderer checks; measured artifact/startup impact where relevant. Full layout completion requires zero outstanding structural errors, not suppressions.                                                                                                                                                                                                    |
| **SO7 — presentation / Dependent**               | R9a owners qualify dependencies/catalogs, migrate deterministic product composition, then qualify Jev-backed AI mode after R10a.                                                                                                                                                                                                                                                                                                                                                                                  | PF/DF-27 view parity and PF/DF-28 isolation/fault/performance evidence. Trusted authored components, Effect Schema and provider-down operation remain required.                                                                                                                                                                                                                            |
| **MF0 — modular features M0 / Source candidate** | Each feature descriptor sits beside its protocol scope; one `projections.coordinator` field replaces `agent` (D-102); coordinator tools and allowlist derive from descriptors; the `receipt.list` filter is type-checked against them (D-113); Node dispatch uses context-preserving adapters; the SDK checks bindings instead of copying them.                                                                                                                                                                   | 40 tools (now in registry order) and 7 worker tools equal main; receipt partition equal (80/96 now); registry parity 0; CLI standalone +5,084 bytes (ceiling 345 KiB). D-113: the receipt filter and SDK typed-call lists are static lists type-checked against the descriptors, so the web renderer sheds them (−58,943 raw, −9,925 gzip bytes; CLI −252). Next: M1 with CLI slice 1.     |

Recommended order: SO1 and SO1a -> SO2 -> SO3 -> SO4 -> SO5 -> incremental SO6 -> SO7,
with source-organization migrations in the SO6a-SO6g order (`services/node` last;
SO6e and SO6f landed before SO6c and SO6d),
and SO0 repeated for each admission. Harden test discovery and lint-cache inputs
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

### R0b — Effect everywhere, minimal dependencies and robust tests

**Owner direction (2 October 2026).** Maximize Effect across the monorepo, keep
only the dependencies that are strictly needed (Effect, Pi, `@vllnt/*` and
Vercel packages such as the AI SDK are allowed; framework requirements are kept
with a recorded reason), and prefer tests that exercise real boundaries over
mocks, which can hide defects behind false positives. Each track ends in a
mechanical check, not a document.

| Phase                                             | Deliverable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Acceptance                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **EF0 — Effect 4.0.0 / Done**                     | Move `effect` and `@effect/*` from `4.0.0-beta.106` to `4.0.0` stable after the TypeScript 7 upgrade and SO6g land; the owner approved the release-age exception for Effect.                                                                                                                                                                                                                                                                                                               | Every package builds and tests green; registry parity 0 findings; public export snapshots unchanged unless a documented Effect change requires it.                                                                                                                                                        |
| **EF1 — Effect adoption audit / Done**            | Per-package inventory of non-Effect orchestration, timers, retries, validation, configuration, logging, HTTP, process and file access outside named boundary adapters.                                                                                                                                                                                                                                                                                                                     | Counts per package and an allow-list of boundary adapters, recorded beside the rules.                                                                                                                                                                                                                     |
| **EF2 — Effect everywhere / Dependent**           | Migrate each package to Effect services, layers, `Config`, `Schema` and platform modules; React rendering and native, Tauri, Expo and Pi adapters stay thin boundaries.                                                                                                                                                                                                                                                                                                                    | Gap count 0 outside the allow-list, enforced by lint rules at error severity with a shrink-only baseline like SO1c.                                                                                                                                                                                       |
| **DEP0 — dependency review / In progress**        | Inventory every dependency with its real use, weight and an Effect or built-in replacement.                                                                                                                                                                                                                                                                                                                                                                                                | Owner decision list in the [decision log](./docs/decisions.md).                                                                                                                                                                                                                                           |
| **DEP1 — dependency minimum / In progress**       | Remove or replace each approved candidate, one commit per package.                                                                                                                                                                                                                                                                                                                                                                                                                         | Dependency and lockfile package counts fall; a policy check fails on any new dependency outside the allow-list without a decision entry.                                                                                                                                                                  |
| **DEP2 — upstream `@vllnt` footprint / Deferred** | `@vllnt/eslint-config`: make preset plugins optional peers, root entry exports only `base` and `nodejs`, other presets by subpath; a breaking 3.0.0 tracked in [vllnt/eslint-config#24](https://github.com/vllnt/eslint-config/issues/24) (a lazy root re-export breaks `require()` and Yarn PnP). `@vllnt/ui`: kept as is by owner decision; all 46 dependencies are used, and optional integration peers would break webpack builds of consumers that miss them (Turbopack builds pass). | After eslint-config 3.0.0: drop the Convex `packageExtensions` entry and the `handlebars` override, and add the preset plugins as dev dependencies where their presets are used (root `turbo`; client `react`; site `nextjs`). Measured: a `nodejs`-only consumer 407 → 167 packages, the root 377 → 176. |
| **TQ0 — test baseline / In progress**             | Measure line and branch coverage per package, inventory mocks of owned code, and list timing-sensitive tests.                                                                                                                                                                                                                                                                                                                                                                              | Published numbers per package; every flaky test named with its cause.                                                                                                                                                                                                                                     |
| **TQ1 — real-boundary tests / Dependent**         | Replace mocks of owned code with real SQLite, loopback HTTP, temporary processes and directories, and Effect test layers (`TestClock`); fixtures only for third-party vendor APIs; contract tests for every operation.                                                                                                                                                                                                                                                                     | Mocks of owned code at 0 outside an allow-list; timing tests deterministic.                                                                                                                                                                                                                               |
| **TQ2 — coverage and test-strength gates**        | Coverage floors per package that only rise, and a mutation-testing pilot on the protocol and SDK to find assertions that cannot fail.                                                                                                                                                                                                                                                                                                                                                      | Floors enforced in CI; pilot report with surviving mutants triaged.                                                                                                                                                                                                                                       |

**EF0, done 2 October 2026 ([D-065](./docs/decisions.md#d-065)).** `effect`,
`@effect/platform-node-shared` and `@effect/vitest` are 4.0.0, with Vitest
5.0.1. Every package builds and tests green, registry parity has 0 findings
and the protocol public export snapshot is unchanged. The CLI standalone grows
from 259,700 to 279,060 bytes under a ceiling raised to 277 KiB, the Node
executable from 3,006,405 to 3,037,358 bytes, and the client web entry by
81,447 bytes (62,147 after the Lucide removal below).

**R0b gates, 2 October 2026 ([D-066](./docs/decisions.md#d-066)).** EF1 is
done and EF2's lint gate is in place: the `maia-effect` rules
([Effect boundaries](./docs/effect.md)) run at error severity on every
workspace `src/`, with an allow-list of adapter files per capability. Their
baseline holds 1,422 occurrences in 303 entries: Node 920, CLI 230, agent 178,
client 44, client-core 27, SDK 21 and protocol 2 (1,005 Promise orchestration,
265 ambient reads, 110 restricted imports, 25 error classes, 9 raw globals, 8
module-level `let`, no console). The `maia-test` rules
([testing policy](./docs/testing.md)) hold 66 occurrences in 38 entries (59
owned double casts, 7 test sleeps, no owned module mocks): Node 30, CLI 19,
client-core 14, client 2 and agent 1. TQ0 coverage, lines and branches of the
files each suite loads: protocol 97.92/87.80%, client-core 93.71/87.90%,
client 92.38/88.04%, SDK 91.17/90.30%, Node 87.77/75.43%, agent
85.83/80.02%, CLI 84.85/86.29%, desktop scripts 66.50/88.24% and site
100/100% (`pnpm coverage`). TQ0 still names no flaky tests. The startup budget
measures again (native protocol 3 accepted; Node bundle ceiling 3,264 KiB),
and a managed Pi worker cold start takes 222-248 ms on a laptop
(`agent.worker.cold_start.ms`).

**DEP1, first wave (2 October 2026).** Removed `typebox` (agent),
`@tailwindcss/typography`, `@mdx-js/react`, `postcss` and `autoprefixer`
(site) and `lucide-react-native` (client), together with Effect 4.0.0's
runtime dependencies and the Pi 0.87.1 update. Direct external dependencies go
from 60 to 55, lockfile package versions from 1,478 to 1,472 (package names
from 1,349 to 1,308; Pi 0.87.1 pins its own esbuild 0.28.2 beside the
repository's 0.28.1), and a clean install from 1,627 to 1,586 MiB. Next:
`jsonc-parser` and the unwired Node configuration code, the React Native
peer-only packages after a native build check, `yaml` and `xstate`.

**EF2 and TQ1 for client-core and the client (2 October 2026).** Both
packages reach 0 in the `maia-effect` and `maia-test` baselines (client-core
27 and 14, the client 44 and 2): one `IdGenerator` per package on Effect
`Random` replaces the module-level ID counters, `Clock` replaces the clock
read, `Data.TaggedError` replaces nine error classes, the client runs every
program through one runtime bridge in `src/platform/runtime`, and an Effect
transition table with a `Ref` replaces the client's XState terminal
lifecycle, so the client no longer depends on `xstate`. Tests build the real
SDK client over a scripted transport and use `TestClock` instead of sleeps.
Coverage: client-core 94.56/89.03% (from 93.71/87.90%); the client
90.14/88.21% (from 92.38/88.04%), lower in lines only because its tests now
load the terminal controller, which no test loaded before. The web entry
grows by 7,203 bytes (0.21%). The protocol's two `process.env`
reads in `local-node/profile-location.ts` remain: removing them without a
behavior change needs the SDK and Node callers to pass those values.

**EF2 and TQ1 for the SDK and the CLI (2 October 2026,
[D-068](./docs/decisions.md#d-068)).** Both packages reach 0 in the
`maia-effect` and `maia-test` baselines (the SDK 21 and 0, the CLI 230 and
19). Every SDK operation is an Effect value behind the unchanged Promise API,
and `@maiaos/sdk/node/effect` is the one public Effect entry. Every CLI command
runs as an Effect program on one runtime at the process entry, with `Config`,
`Crypto`, `Stdio`, `FileSystem` and `ChildProcess` services; its tests build
the real Effect SDK client over a scripted transport instead of 19 owned
casts. Coverage: SDK 90.49/91.05% (from 91.17/90.30%), CLI 88.55/86.86%
(from 88.17/86.25%). The CLI standalone grows from 279,060 to 291,324 bytes
under a ceiling raised to 288 KiB, and the cold start of `help` and
`--version` from 73 to 84 ms (`pnpm metrics:compare`, load average 29).

**DEP1, Pi 1.0.0 (2 October 2026, [D-067](./docs/decisions.md#d-067)).** Pi
moves from 0.87.1 to 1.0.0 under a name-level release-age exclusion for
official `@earendil-works/pi-*` packages and one exact
`@earendil-works/chord@1.0.0` entry, removed after 8 October 2026, 19:13 UTC.
Pi's built-in codemode, llama.cpp, MCP and tool-search extensions are proven
off on every Maia path, and two older ambient reads of the user's Pi profile
and project prompt files are closed. Lockfile package versions go from 1,480
to 1,473 and a clean install grows by 117,855 bytes (0.01%). The agent npm
pack grows by 116,916 bytes (4.25%; the managed worker bundles Pi), the Node
executable by 91 bytes, and a cold managed worker start is unchanged (261 ms
before, 264 ms after, p = 0.67).

### M0 — continuous measurement

**Owner direction (2 October 2026).** Measure the whole ecosystem on every
update, show improvements and regressions, and make regressions trigger
action, with tooling that scales and needs no service
([decision](./docs/decisions.md#d-064), [design](./docs/benchmarks.md)).

| Phase                                           | Deliverable                                                                                                                                                                                                                                                                                                                 | Acceptance                                                                                                                                                                                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M0a — first slice / Source candidate**        | A metric catalog with owners, units, directions, noise classes and thresholds; the `maia.metrics/v1` snapshot; `pnpm metrics`; `pnpm metrics:compare` (base built in a temporary worktree, interleaved runs, Welch's t-test); a `metrics` CI job on pushes to main with artifact baselines and `Metrics-Accepted` trailers. | Tooling tests for statistics (against t-table values), schema, verdicts, acceptance, collectors and the workflow; a real snapshot and a real comparison against `origin/main~3`; `pnpm check:quality` green. Pending: the first CI run on main. |
| **M0b — Node benchmarks / Next**                | Node package scripts for the port-lease, hold and an accepted loopback mutation benchmark; the release-manifest verifier accepts native build metadata protocol 3 so the startup budget measures again.                                                                                                                     | `pnpm metrics --suite node` reports every `node` metric on macOS and Linux; the runner calls package scripts, not Vitest scope filters.                                                                                                         |
| **M0c — developer loop / Next**                 | Hooks record their own durations; CI job minutes and per-package test time come from the Actions API.                                                                                                                                                                                                                       | `dx.hook.*`, `dx.ci.job.minutes` and `dx.test.s` in snapshots; the CI job summary shows them.                                                                                                                                                   |
| **M0d — health from R0b / In progress**         | Collect the EF1 Effect-gap count, the TQ0 mocks of owned code and named flaky tests, and coverage per package.                                                                                                                                                                                                              | `effect.gaps`, `tests.owned_mocks`, `tests.flaky.known` and `coverage.lines` per package, each with a fail threshold once its R0b gate exists.                                                                                                  |
| **M0e — feedback and history / Owner decision** | Comparisons on pull requests, durable history past 90 days, or a hosted service ([open decisions](./docs/benchmarks.md#open-decisions)).                                                                                                                                                                                    | The owner's choice is in the decision log and live in CI.                                                                                                                                                                                       |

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

#### R11 port map

The reviewed port ([D-069](./docs/decisions.md#d-069)) moved six class A
behaviors into Maia agent: the safety guard and the search bounds on every
path, the rest in the standalone `maia agent` only
([port record](./docs/maia-agent/pi-harness-port.md)). Each class B source
below stays out of the agent until its owning slice ships it as a registered
operation; Maia agent then calls that operation through the SDK or CLI, never
local files or ambient keys. Acceptance adds to the slice's own criteria.

| Source (`vllnt/pi-config` `b90808fb`)                                          | Owning slice | Acceptance note                                                                                                                       |
| ------------------------------------------------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `pi-goal` verify-at-settle and rewrite optimizer, `pi-agent-review`, `pi-eval` | R10a, S8     | Verification and review run through the Node evaluation service with a granted Connection; a verdict never closes a goal              |
| `pi-tasks` shared boards, hub and continuation                                 | S19, R8      | Shared boards are Run-ledger tasks; continuation is a Routine wake with a budget and receipt, never a hidden turn                     |
| `pi-goal` and `pi-tasks` context in managed Sessions                           | R1           | The Node compiles goal and task projections into the context manifest with digests and byte counts                                    |
| `pi-prompt-conformance` observer                                               | R1           | `context inspect` and `context lint` report per-source bytes, digests and tool-metadata budget findings                               |
| `pi-cd`, `pi-projects`                                                         | R1           | Path scope comes from an exact Project and activation; no command rewrites the process environment                                    |
| `pi-session-scratch`                                                           | R2           | The execution profile grants one Session-owned writable scratch root; Node removes it with a cleanup proof                            |
| `pi-daemon` `shell`, durable daemons                                           | R2, S21      | Bounded argv `shell` under an execution profile; durable services are Node operator operations with receipts                          |
| `pi-memory`                                                                    | R4, R11 AG3  | Scoped read-only `memory.*` with bounded results; no ambient history injection                                                        |
| `pi-crons`, `pi-routines`                                                      | R8           | Cron and manual Routines start or wake an exact Session with tick uniqueness, budgets and receipts                                    |
| `pi-custom-compactor`, `pi-exa`                                                | R11 AG3      | A compaction record and a web adapter under an `ExternalAdapterGrant`; secrets stay in the Node secret store                          |
| `pi-codex-pool`, `pi-vercel-policy`                                            | S2, S24      | Account rotation through a recorded `connectionPool` or a gateway Connection; no `auth.json` rewrite                                  |
| `pi-worktree`                                                                  | S5           | Worktree create, list and archive per Session; a dirty or in-use worktree is never removed                                            |
| `pi-events`, `pi-telemetry`                                                    | S12, T0–T7   | Ordered Node events and local telemetry replace the session-local stream and worker                                                   |
| `pi-config`                                                                    | S13          | Configuration edits go through `config.plan` and `config.apply`; `~/.pi` is never read                                                |
| `pi-search`: enabling Pi's `find` and `grep`                                   | R11 AG1      | `fd` and `rg` resolve from a Maia-owned directory or `PATH`, never `~/.pi/agent/bin`; a hostile-profile test runs both tools          |
| `agents/*.md`, `prompts/*.md`, `skills/agent-surface-maintenance`              | R3, R11 AG1  | The definition schema gains tool grants, model profile and limits before activation; templates and Skills are digest-pinned resources |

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
  backup/restore, update/rollback and logging. macOS secret-storage evidence is not
  Linux evidence. Name any missing adapter/dependency before approval and implementation.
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

**Status (2 Oct 2026):** source candidate. The Desktop Work cockpit
([decision](./docs/decisions.md#d-079)) loads one bounded index, follows one
`observe.events` feed and reads runtime health once per interval; Playwright
measures it on a synthetic 24/96/1,056 fixture and its 2x case (key-to-paint
p95 about 31 ms, two frames, in headless Chromium). Since 3 Oct 2026 it serves
routed pages in one app shell behind a Node boot gate, with search, filter and
page in the URL ([decision](./docs/decisions.md#d-091)). The index load
reads Workspaces with their Projects from `container.index.list` pages of 500
rows (since 3 Oct 2026: 1 request instead of 505 for 500 Workspaces, limits
1,000 Workspaces and 2,000 Projects;
[decision](./docs/decisions.md#d-109)), pages one whole-Node `session.list`
(S44), the attention list orders the
reasons the Node reports, failures are classified by the SDK and Desktop
changes arrive through the SDK's `watchNodeChanges`. The Session page
mounts the live Session view with its composer and dictation in the shell's
dock, and `/nodes` narrows every page to one registered Node or shows them
combined. DF-20 with real Nodes and 24 live activations remains open.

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

### Local telemetry (T0–T7)

Design: [local telemetry](./docs/maia-node/telemetry.md). Data stays on each
Node; export is an explicit capability; telemetry produces reports, never
automatic changes. Defaults: `basic` on for stable and next; every level on for nightly and
development builds, with a first-run notice; export always off until a person
enables it. Storage and CPU figures below
are targets to measure, not observations.

| Slice | Deliverable                                                                                                                                                                                                                   | Acceptance                                                                                                                                                                                                                                  |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T0    | Consolidate the existing diagnostics: one schema constant, metric factories instead of module-level descriptors, stderr for warnings only, span sampling (errors, slow and root spans), `diagnostics.ndjson`, 7-day retention | Idle Node writes at most 50 KB/h; a second in-process profile sees every metric; existing tests pass                                                                                                                                        |
| T1    | Turn usage for Claude Code, Codex and Pi: tokens, cost, model and duration settled with each turn                                                                                                                             | 100% of completed fixture turns carry usage; Claude per-turn cost sums to the SDK total within 0.1%; no content fields                                                                                                                      |
| T2    | `telemetry.sqlite`, `telemetry.status`, `telemetry.query` (usage, node), `telemetry.purge`, levels with `basic` on                                                                                                            | Rollup under 0.2% of one core at idle; 128-row batch commits at p99 under 10 ms; under 1 MB/day at 50 Sessions × 20 turns; expired rows gone within 1 h; `query usage` p95 under 100 ms over 90 days                                        |
| T3    | Skill, Run and harness views (after S19 and S22)                                                                                                                                                                              | Figures for the S22 N = 1, 3 and 8 scenarios match a hand count                                                                                                                                                                             |
| T4    | Loopback OTLP/HTTP JSON receiver for Claude Code and Codex (`detailed`, opt-in)                                                                                                                                               | At least 95% of fixture events mapped to the right Session; unauthenticated, foreign-Session, oversized and protobuf requests rejected; no identity attributes stored; under 1% of one core with 8 Sessions; under 20 MB/day at 1,000 turns |
| T5    | CI runs, jobs, steps and test results pulled per Project (opt-in)                                                                                                                                                             | 100 runs synced in under 60 s; re-sync creates no duplicates; flaky tests reported                                                                                                                                                          |
| T6    | Federated queries across Nodes (after S14)                                                                                                                                                                                    | A three-Node query returns per-Node coverage; no content crosses Nodes                                                                                                                                                                      |
| T7    | Export capability with preview, confirmation and receipt                                                                                                                                                                      | Preview shows exact classes, counts and bytes; standard tools read the bundle; revocation works                                                                                                                                             |

## Later boundaries, not prerequisites for the first portfolio journey

### Direction: an organization's agent hub

Maia is the coordination hub for any agent and harness. An organization runs a
Maia Node that people's agents (Claude Code, Codex, Pi, external A2A agents)
connect to; they delegate to each other through it with Node-stamped identity,
grants, human approvals and receipts. v1 stays focused on one user's swarms,
and every v1 slice keeps this path open: a generic principal model in S18
(human, Session, external peer), principal- and grant-based messaging in S17,
the Run ledger and receipts as the audit trail, A2A ingress after S17, and no
network exposure before remote authentication (MN0). The designs already exist
in [team Workspaces and control Nodes](./docs/team-workspaces-and-control-nodes.md)
and the [Node identity and tenancy model](./docs/maia-node/architecture.md#identity-authentication-and-tenancy).

Not built yet, and required before an organization deployment: person identity
(SSO/OIDC), authenticated remote access, isolation between people on a shared
Node (separate OS users or containers; today's containment bounds the process
tree, not the user), a cross-person delegation and consent policy, agent
discovery, per-person quotas, and federation between organizations.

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

| Stage | Deliverable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Status                                                                      |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| RL0   | Fix the canary pipeline (unknown `--mode` option, version mismatch, agent identity pinned before the version rewrite); per-platform Node packages (`darwin-arm64`, `linux-x64`) built once and tested as tarballs; clean-install and upgrade-from-published smoke tests on macOS and Linux                                                                                                                                                                                                           | Next                                                                        |
| RL1   | `version.txt` lockstep version; versions, changelog, tags and GitHub releases computed from Conventional Commits; channel from version suffix; scheduled nightly (6-hour minimum, green `main` only); next and stable promotion workflows wired but disabled by a repository variable (`scripts/release/version.mjs` computes channel versions as a source candidate); fast CI (cached pnpm store and Turborepo cache, affected-only pull requests, sharded tests, macOS and Linux native-host jobs) | Next                                                                        |
| RL2   | `node.hello` handshake in protocol, SDK, Node, CLI and desktop; Node reports version, channel and commit; tolerant response readers; operation-registry diff check in CI; skew policy and `protocol_incompatible` errors naming the side that is behind                                                                                                                                                                                                                                              | Next                                                                        |
| RL3   | One home `~/.maia` with versions inside (`versions/<v>`, `current`, profiles, `run/`) and an automatic, backed-up migration from the split state, observability and runtime directories; one installer for macOS and Linux (private pinned runtime, LaunchAgent or systemd user unit pinned to an exact version, cgroup delegation); `maia remote install <host>` over SSH                                                                                                                           | Next; the Linux process host it needs is done (source candidate)            |
| RL4   | Update checks in the Node, notices in the CLI; `maia update` (side-by-side install, preflight, drain, backup, switch, restart, verify, rollback, receipt); `auto`/`notify`/`off` policies; `maia node update --host` for remote Nodes                                                                                                                                                                                                                                                                | Dependent on RL0–RL3                                                        |
| RL5   | Desktop: signed Tauri updater with one feed per channel, Node update from the app                                                                                                                                                                                                                                                                                                                                                                                                                    | Dependent on RL1 and the owner's signing identities and public release host |

## Release and dogfood gates

Run the applicable owning tests and the repository release gates:

```sh
pnpm check:quality
pnpm test
```

The [dogfood specification](./docs/clients/portfolio-dogfood.md) defines fixtures,
expected outcomes, faults, artifact capture, safety and cleanup for DF-00–DF-29.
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
