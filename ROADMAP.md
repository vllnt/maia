# Roadmap

This file distinguishes observed implementation from candidate and planned work. Source presence alone does not qualify a feature.

## Status vocabulary

- **Implemented:** callable in the current foundation and covered at its useful boundary.
- **Candidate:** source exists, but the public release surface or production evidence is incomplete.
- **Blocked:** a required contract or boundary is unresolved.
- **Planned:** design direction only.

## Target implementation specifications

The implementation target is split by owner:

- [`docs/maia-agent/architecture.md`](./docs/maia-agent/architecture.md) — native Pi SDK kernel, prompt/context, Skills, and Agent tool policy;
- [`docs/maia-node/architecture.md`](./docs/maia-node/architecture.md) — durable Session state, workers, effects, recovery, traces, and evaluations;
- [`docs/maia-swarm/architecture.md`](./docs/maia-swarm/architecture.md) — Projects, Routines, Session trees, queues, placement, scale, and voice routing;
- [`docs/providers/architecture.md`](./docs/providers/architecture.md) — Login, Connections, provider/executor/realtime adapters;
- [`docs/clients/architecture.md`](./docs/clients/architecture.md) — desktop-first Expo/Tauri and mobile client boundaries, Swarm Canvas, voice, streaming, and qualification;
- [`docs/reference/contracts.md`](./docs/reference/contracts.md) — normative cross-domain schema, version, operation, event, receipt, worker, and generation rules;
- [`docs/reference/cli.md`](./docs/reference/cli.md) — sole exhaustive CLI, interactive Agent command, model/voice tool, JSON, and migration reference.
- [`docs/operations.md`](./docs/operations.md) — Control Node topology, SQLite, identity, backup/restore, observability, SLOs, retention, and release evidence.
- [`SECURITY.md`](./SECURITY.md) — reporting, security invariants, and incident response.

These are proposed contracts, not implementation claims. A target section becomes implemented only when its protocol, service, client, migration, tests, and observed evidence agree.

## Workspace and Project experience backlog

[Workspace and Project user stories](./docs/clients/workspace-project-stories.md)
define planned creation, updates, membership, navigation, conversation scope,
and lifecycle/recovery acceptance criteria. They do not enable gated operations
or claim client delivery.

## Implemented foundation

### Protocol and local control plane

- Effect schemas and runtime validation for the current protocol registry.
- Local IPC envelopes, bounded framing, typed errors, and loopback discovery.
- SQLite-backed projects, workspaces, sessions, turns, receipts, terminal records, and selected orchestration projections.
- JSON-first CLI help with implemented versus source-candidate classifications.
- Strict shared TypeScript and ESLint configuration.

### First-party agent

- `maia agent` based on official `@earendil-works/pi-coding-agent` packages.
- Interactive, text-print, and JSON-event modes.
- Maia-owned auth/model home under `~/.maia/agent`.
- No ambient external agent-resource discovery.
- Reviewed built-in destructive-command guard.
- Explicit digest-pinned project extension and skill loading from `.maia/maia.json`.
- Deterministic `AGENTS.md` context loading and isolated Pi session storage.
- Versioned, bounded NDJSON managed-worker protocol with an in-memory Pi session, durable-history input, idempotent request handling, and interruption tests.

### CLI contract cleanup

- Runtime selection is removed from `session create`; the client selects Pi internally.
- Legacy Codex and `pi-rpc` integration and runtime-discovery families are not advertised by CLI help or routed by the CLI.
- `maia agent extension digest` provides the activation digest for project resources.

## Candidate

These areas have meaningful source and tests but are not complete release claims:

- execution worktrees, checkpoints, placements, and relocation;
- durable Runs, Tasks, Dispatches, questions, and mailboxes;
- live terminal controller leases and recovery;
- node packaging, native process ownership, monitoring, and telemetry;
- shared Expo renderer and Tauri Desktop projections;
- managed Pi session activation through a self-contained, closure-verified worker bundle, deterministic persisted provider selection, private process-manager authority, durable history, interruption, and restart reconciliation. The packaged Windows Job Object host is the only current production hard-containment path; other hosts fail closed.

Candidate commands remain classified as such in `maia help --json`.

## Blocked

### Managed Pi release qualification

The managed worker is now the active Node session implementation. Existing durable `runtime: "pi"` and `profile: "pi-rpc"` values remain compatibility identities and no longer select the transitional adapter.

Release qualification still requires:

1. qualify a hard-containment host for the desktop-first macOS target;
2. collapse protocol runtime/profile variants into fixed Pi semantics;
3. prove CLI, SDK, Node, events, and receipts agree in contract tests;
4. record clean-host worker, interruption, crash-recovery, and rollback evidence.

The unused Codex and Pi RPC Session runtimes and installed-harness version detector have been deleted. Independently registered probes, authorization operations, filesystem inventory, and durable compatibility readers remain.

### Release qualification

No npm release is qualified until packed artifacts, generated notices/SBOMs, clean-host install, startup, fault, recovery, and documentation checks pass with recorded evidence.

## Team Workspace and multi-Control-Node dependency order

The complete client path is deliberately split into three ordered boundaries:

1. [GitHub issue #5](https://github.com/maiaos/maiaos/issues/5) supplies only the unified HTTP/WebSocket transport, secure local bootstrap/discovery, and explicit per-Node endpoint/credential groundwork. It does not define team membership, authorization grants, active context, or cross-Node product state.
2. The [team-Workspace and multi-Control-Node slice](./docs/team-workspaces-and-control-nodes.md) defines Node-owned users, devices, memberships, roles, invitations, revocation, Project/repository grants, and per-user/client context. It also defines the client-owned paired-Node directory, one explicit SDK connection per Node, isolated credentials and state, concurrent-client conflict semantics, receipts, audit evidence, and authorization-filtered snapshots/streams.
3. [GitHub issue #3](https://github.com/maiaos/maiaos/issues/3) adds the Node-authoritative Swarm topology graph only after those identity, visibility, context, epoch, and policy-revision boundaries exist.

The current `Workspace` and `workspace.membership.attach` names refer to an execution/check-out context and a Project/repository relation, not a team or user membership. Before a team `Workspace` is introduced, that aggregate migrates compatibly toward `ProjectEnvironment`, and `workspace.membership.attach` is replaced by an explicitly ProjectEnvironment-scoped Project/repository link operation. Historical identifiers, events, receipts, and rows retain their original meaning; no migration may reinterpret them as people or tenancy data.

This sequence blocks the broader multi-client, mobile pairing, A2A, self-extension, and topology work on the team-authority slice. Maia Node remains the sole authority within each independent Node domain. A client directory, selected Node, cached snapshot, network address, local focus, or secure-store record is only replaceable client state and cannot grant access or merge identities across Nodes.

## Planned delivery order

### 1. Protocol

- Collapse compatibility runtime/profile variants into one Pi agent contract.
- Add closed schemas for `~/.maia/config.jsonc`, `~/.maia/projects.jsonc`, and Project-local `.maia/config.jsonc` with explicit user/Project scope resolution.
- Add `project.inventory.inspect`, `project.inventory.sync`, `session.attachment.open`, and `session.attachment.close` contracts.
- Compatibly rename the execution-oriented `Workspace` aggregate to `ProjectEnvironment`; replace `workspace.membership.attach` with an unambiguous ProjectEnvironment Project/repository link operation before reserving Workspace membership vocabulary for users and devices.
- Define strict Control Node, User, Device, team Workspace, role, invitation, revocation, per-user Project/repository capability-grant, client registration, and per-user/client active-context contracts. Exact IDs, revisions, expiry, policy version, and authorization scope are mandatory; no target may mean every Node or every member.
- Define authorization-filtered snapshot and stream records whose signed cursors bind Control Node identity, epoch, principal, policy revision, scope, order, coverage, and reset reason.
- Define the topology snapshot/delta family only after the team and multi-Node authority contracts, with canonical Node-issued resource/edge identity and no client-authored lifecycle, health, permission, attention, or relationship state.
- Retain old database migrations only where required to read existing state; never reinterpret historical Workspace membership rows as team membership.
- Mechanically check every operation exposure against the registry.

### 2. SDK

- Keep one explicit authenticated connection per exact Control Node; never retarget an existing client or in-flight operation when selected Node changes.
- Transport Node identity, epoch, authorization-filtered snapshots/deltas, cursors, gaps, policy revocation, and reset requirements losslessly without implementing domain projection policy.
- Expose typed team membership, invitation, revocation, capability-grant, per-user/client context, receipt, audit, and topology operations only from the protocol registry.
- Keep credential storage behind injected platform ports. SDK clients accept exact credentials and endpoints but do not own secure storage, infer organization membership, or merge state across Nodes.

### 3. Node and Pi worker

- Keep the official-Pi managed worker as the sole Session activation adapter.
- Make interruption, retry, idempotency, event ordering, and cleanup observable.
- Prove restart recovery without replaying completed model work.
- Replace the Node-wide `active_workspace_context` singleton with a Node-owned, revision-fenced context keyed by the exact authorized user/client identity. Context changes for one client never retarget another client or already-open work.
- Own team Workspace membership, roles, invitations, device authorization, independently revocable Project/repository grants, ordered receipts, and audit evidence. Concurrent writes use explicit compare-and-set/idempotency and deterministic conflicts rather than last-writer-wins behavior.
- Filter every snapshot, stream, topology node/edge, event, and receipt before transport. An epoch, cursor, coverage, or policy mismatch fails closed and requires a bounded resnapshot.
- Implement the mandatory causal timeline, health checks, evidence watermark,
  backup/restore, and fault runbooks before enabling background autonomy.
- Implement the Node-wide observation plane: authoritative and diagnostic
  lanes, logical partitions, batching, shared fan-out, resumable cursors,
  processor checkpoints, explicit gaps, and aggregate SDK subscriptions.

### 4. CLI-first client

- Complete the CLI as the first client and first executable consumer of every team, multi-Node, context, observation, and topology operation before Desktop/mobile projection.
- Keep JSON bounded and stable; keep diagnostics on stderr and always display the exact Control Node and Workspace/Project/repository targets.
- Add preview and confirmation flows for every consequential mutation, with deterministic stale-revision, revoked-grant, invitation, and concurrent-client conflict output.
- Keep local `InteractiveMode` and add the minimal Pi SDK attachment TUI over
  `session.attachment.*` and `observe.session`; do not build a dashboard or
  terminal emulator.

### 5. Orchestration and A2A

- Migrate existing Task/Run/Dispatch records into explicit internal history or target Session/activation/message projections without creating a public scheduling Task graph.
- Qualify Agent Session trees, Routine ticks, workers, leases, mailboxes, reservations, and artifacts.
- Map each accepted A2A task to one durable internal Maia A2A task record and one exact Session activation lineage while preserving all identities.
- Keep MCP limited to tools and context, never Project, Session, Routine, or scheduling truth.

### 6. Voice

- Expose only registry operations allowed by voice policy.
- Default to no raw audio retention and opt-in transcript persistence.
- Require the same confirmation and receipts as CLI and API.

### 7. Desktop and mobile

- Maintain a client-owned directory of paired personal and organization Control Nodes, with one explicit SDK connection, secure credential handle, epoch, and isolated cache partition per Node.
- Make active-Node switching explicit. It may change where new navigation begins but never retarget an open Session, operation, subscription, confirmation, or receipt; those remain pinned to their originating Node.
- Project Node-owned team Workspace membership and per-user/client active context without allowing local focus, directory metadata, or cached grants to become authority.
- Deliver Desktop first: the existing Tauri macOS shell hosts the local Expo
  web export as one full-screen, route-free cockpit.
- Implement the accessible 2D Swarm Canvas, semantic zoom, exact focus,
  snapshot/event coverage, evidence timeline, and Administrator voice Session.
- Keep the Expo web export internal to Tauri and tests; do not ship a standalone
  web control application.
- Qualify Desktop scale, accessibility, reconnect, policy revocation, renderer
  crash isolation, packaging, signing, updates, and rollback.
- Follow immediately with one native Expo mobile application: iOS physical
  device first, then Android parity from the same `apps/client` source.
- Use Expo development builds from the first native slice. Expo Go is not
  evidence for audio, push, deep links, secure storage, WebRTC, or packaging.
- Keep mobile voice-first with a clustered 2D Canvas, attention, focus,
  timeline, confirmation, receipts, notifications, and reconnect.
- Admit an optional 3D renderer only after the 2D scene contract and scale,
  accessibility, power, fallback, and security gates pass.
- Never let cached client state, focus, layout, voice, or visualization invent
  authority, health, target identity, or lifecycle state.

## Release gates

A release candidate must pass:

```sh
pnpm check:quality
pnpm test
```

It must also prove:

- clean packed artifacts and provenance;
- no committed secrets or runtime state;
- operation registry, CLI, SDK, and node agreement;
- deterministic clocks, identifiers, transports, and worker layers in tests;
- no legacy runtime-selection surface in shipped help or documentation;
- all target launch flags, interactive Agent commands, model tools, and JSON outputs are generated from or checked against the operation registry;
- every authoritative transition is correlated through event, activation,
  attempt/effect, receipt, and evidence watermark or admission fails closed;
- TUI, CLI, and SDK live views pass the same snapshot/cursor/reset fixture corpus;
- one aggregate observation feed can follow many Projects/Sessions without
  increasing worker emissions, and slow clients/processors cannot backpressure
  workers or provider sockets;
- Swarm rebuilds its required projections from durable checkpoints and never
  schedules from diagnostic-only records;
- Maia Node and Maia Swarm ownership tests reject cross-layer direct writes;
- rollback and recovery instructions for every consequential migration.
- one Desktop and one physical mobile client pass the same observation,
  focus, voice, confirmation, gap, reset, policy-revocation, and
  outcome-unknown fixtures before their respective qualification;
- the Swarm Canvas meets the bounded level-of-detail and interaction budgets
  in the client architecture without opening per-Agent streams;
- no production route or deployment exposes the Expo web renderer as a
  standalone control application.
