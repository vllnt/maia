# Maia OS

Maia OS is a local-first control plane for durable AI work. It provides typed operations, a JSON-first CLI, a loopback node, receipts, sessions, turns, workspaces, terminals, and orchestration records.

The repository is pre-release. Help output classifies callable foundation operations separately from source-implemented candidates; source presence is not a release claim.

## Agent harness

`maia agent` is Pi rebranded for Maia. It is built on the official [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) SDK and keeps the standalone Pi interaction and extension model under the `maia agent` command; it never invokes or requires an installed `pi` executable.

Extend Maia Agent the same way as standalone Pi: an extension may register model tools, interactive slash commands, CLI flags, shortcuts, renderers, providers, and lifecycle hooks. Maia does not create a parallel plugin API or a growing set of product-specific feature flags. Maia-owned extensions use the upstream Pi extension API, while Maia continues to own configuration paths, durable control-plane state, authorization, and receipts. It never reads or modifies ambient `~/.pi` state.

Local `maia agent` uses Pi SDK `InteractiveMode`. A planned `maia session attach`
(not implemented yet) will use a small Pi TUI renderer for turns, tools, health,
detach, and reconnect. Node remains the source of the live causal timeline, so
the same observability API can power mobile, desktop, and voice without making
the TUI an authority. The proposed Maia Swarm orchestrates the same Maia Agent runtime; it is not another
agent harness.

The Control Node is also the single streaming server for Agent, Swarm, Node,
provider, voice, A2A, security, and storage observations. Sessions are
observable automatically. Applications open one authorized aggregate feed,
while bounded batching, logical partitions, shared fan-out, resumable cursors,
and processor checkpoints keep subscribers and bulk processing off worker and
provider execution paths.

The graphical product is desktop-first and voice-first. One Expo application
supplies shared client behavior; Tauri hosts its local web export for macOS,
while Expo native builds target iOS and Android. The web export is not a
standalone product application. The desktop and mobile cockpit keeps one
infinite 2D Swarm Canvas visible, with exact focus, live evidence, and voice
control; an optional 3D renderer must preserve the same contracts and pass
separate scale and accessibility gates.

The harness:

- stores its user state under `~/.maia/agent` or `MAIA_AGENT_HOME`;
- loads settings and resources only from explicit Maia-owned paths;
- loads reviewed Maia built-ins before project extensions;
- loads only project resources explicitly listed and digest-pinned in `.maia/maia.json`;
- reads applicable `AGENTS.md` files without treating them as authority grants.

```sh
maia agent
maia agent -e .maia/agent/extensions/review.ts --review-mode strict
maia agent -ne
maia agent --continue
maia agent --print --no-session -- "Explain this repository"
maia agent --json-events --no-session -- "Review the current diff"
maia agent extension digest .maia/agent/extensions/example
maia recovery
```

`maia agent -ne` (or `--no-extensions`) has Pi's standalone meaning: skip discovered executable extensions; explicit `-e`/`--extension` inputs may still load. Reviewed Maia kernel capabilities, Skills, and repository instructions remain available. `maia recovery` is a model-free installation check routed before the full CLI payload; it does not start Maia Node, load Agent extensions, inspect Project configuration, or call a model.

Project extension code runs with the agent process's operating-system permissions. Review it before pinning its digest. Extensions cannot bypass Maia server-side operation authorization, confirmation, compare-and-set, idempotency, or receipts.

## Current foundation

| Area                                                                                     | Current state                                                  |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Protocol registry and Effect schemas                                                     | Implemented foundation                                         |
| `maia` help, status, project, workspace, session, receipt, and selected local operations | Implemented foundation                                         |
| First-party official Pi `maia agent` harness                                             | Implemented foundation                                         |
| Loopback local node, SQLite state, IPC, receipts, and projections                        | Implemented foundation                                         |
| Runs, workers, A2A, voice, Maia Swarm, and graphical clients                             | Candidate or planned; see `ROADMAP.md`                         |
| Managed node-to-Pi worker activation                                                     | Planned; legacy runtime selection is not a CLI product surface |

## Repository map

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — ownership, trust boundaries, and invariants.
- [`ROADMAP.md`](./ROADMAP.md) — implemented, candidate, blocked, and planned work.
- [`docs/maia-agent/architecture.md`](./docs/maia-agent/architecture.md) — Pi SDK kernel, configuration, prompt/context compiler, and Agent boundaries.
- [`docs/maia-node/architecture.md`](./docs/maia-node/architecture.md) — durable Sessions, workers, state, recovery, traces, and evaluations.
- [`docs/maia-swarm/architecture.md`](./docs/maia-swarm/architecture.md) — Projects, teams, Routines, peer Sessions, queues, scale, and voice routing.
- [`docs/providers/architecture.md`](./docs/providers/architecture.md) — Login, named Connections, models, Cursor, and Realtime voice adapters.
- [`docs/clients/architecture.md`](./docs/clients/architecture.md) — desktop-first Expo/Tauri and mobile architecture, voice cockpit, Swarm Canvas, streaming, and delivery gates.
- [`docs/reference/contracts.md`](./docs/reference/contracts.md) — normative IDs, schemas, versioning, operations, events, receipts, worker, and generation contracts.
- [`docs/reference/cli.md`](./docs/reference/cli.md) — target CLI/model-tool grammar, JSON contracts, overlap checks, and current-command migration.
- [`docs/operations.md`](./docs/operations.md) — deployment, SQLite, identity, backup/restore, observability, SLOs, retention, and qualification.
- [`SECURITY.md`](./SECURITY.md) — reporting, security invariants, incident handling, and support scope.
- [`apps/`](./apps/README.md) — CLI and graphical clients.
- [`packages/`](./packages/README.md) — protocol, SDK, local IPC, telemetry, and agent harness.
- [`services/`](./services/README.md) — Maia node and future workers.
- [`.maia/maia.json`](./.maia/maia.json) — current transitional Agent resource manifest; the target shared user/Project configuration is documented in [`ARCHITECTURE.md`](./ARCHITECTURE.md#shared-maia-configuration).

## Development

Use the repository-pinned Node and pnpm versions. The
[development guide](./docs/development.md) covers setup, the daily loop,
isolated parallel worktrees, local gates, CI and troubleshooting.

```sh
pnpm dev:setup
pnpm dev:cli
maia login
pnpm check:changed   # fast gate for your changes; pnpm check runs everything
pnpm dev:worktree create <name>   # isolated worktree with its own Maia profile
```

`pnpm dev:cli` installs `~/.local/bin/maia` for this worktree and rebuilds the CLI when source is newer. `pnpm maia -- help` runs the same launcher without installing. A previous `maia` binary is renamed to `maia.pre-maiaos`.

The shared TypeScript baseline is `@vllnt/typescript`; ESLint extends `@vllnt/eslint-config` and allows zero warnings. Effect is the default runtime for application and service logic.

## Security posture

The complete reporting and incident policy is in [`SECURITY.md`](./SECURITY.md).

- The node binds to loopback by default.
- Secrets, runtime databases, credentials, recordings, and transcripts are not versioned project intent.
- Consequential mutations use preview, explicit confirmation, compare-and-set or idempotency, and receipts.
- Missing identity, policy, revision, ownership, or evidence fails closed.
- A worktree is not a sandbox, and Pi does not provide one implicitly.

## License

Pre-release repository; package licenses are recorded in generated release artifacts and third-party notices.
