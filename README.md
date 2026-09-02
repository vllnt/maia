# Maia OS

Maia OS is a local-first control plane for durable AI work. It provides typed operations, a JSON-first CLI, a loopback node, receipts, sessions, turns, workspaces, terminals, and orchestration records.

The repository is pre-release. Help output classifies callable foundation operations separately from source-implemented candidates; source presence is not a release claim.

## Agent harness

`maia agent` exposes the default first-party Maia harness, built on the official [`@mariozechner/pi-coding-agent`](https://www.npmjs.com/package/@mariozechner/pi-coding-agent) SDK foundation.

Pi SDK supplies agent-loop, model, tool, provider, steering, compaction, extension, and session primitives. Maia composes the product harness and control plane. The proposed Maia Swarm is an orchestration service over the same Maia Agent kernel, not a second harness; its target boundaries are documented below and remain distinct from implemented behavior.

The target keeps a minimal terminal surface: local `maia agent` uses Pi SDK
`InteractiveMode`, and `maia session attach` uses a small Pi TUI renderer for
turns, tools, health, detach, and reconnect. Node remains the source of the live
causal timeline, so the same observability API can power mobile, desktop, and
voice without making the TUI an authority.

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
maia agent --continue
maia agent --print --no-session -- "Explain this repository"
maia agent --json-events --no-session -- "Review the current diff"
maia agent extension digest .maia/agent/extensions/example
```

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

Use the repository-pinned Node and pnpm versions.

```sh
pnpm install
pnpm check:quality
pnpm test
```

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
