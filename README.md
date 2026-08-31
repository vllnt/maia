# Maia OS

Maia OS is a local-first control plane for durable AI work. It provides typed operations, a JSON-first CLI, a loopback node, receipts, sessions, turns, workspaces, terminals, and orchestration records.

The repository is pre-release. Help output classifies callable foundation operations separately from source-implemented candidates; source presence is not a release claim.

## Agent harness

`maia agent` exposes the default first-party Maia harness, built on the official [`@mariozechner/pi-coding-agent`](https://www.npmjs.com/package/@mariozechner/pi-coding-agent) SDK foundation.

Pi SDK supplies agent-loop, model, tool, provider, steering, compaction, extension, and session primitives. Maia composes the product harness: durable identities, explicit resources, workspaces, tasks, goals, runs, workers, events, authorization, receipts, recovery, telemetry, and control-plane behavior. A future Maia orchestrator is a separate harness that can reuse reviewed extension factories.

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
| Runs, workers, A2A, voice, remote fleet, and graphical clients                           | Candidate or planned; see `ROADMAP.md`                         |
| Managed node-to-Pi worker activation                                                     | Planned; legacy runtime selection is not a CLI product surface |

## Repository map

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — ownership, trust boundaries, and invariants.
- [`ROADMAP.md`](./ROADMAP.md) — implemented, candidate, blocked, and planned work.
- [`apps/`](./apps/README.md) — CLI and graphical clients.
- [`packages/`](./packages/README.md) — protocol, SDK, local IPC, telemetry, and agent harness.
- [`services/`](./services/README.md) — Maia node and future workers.
- [`.maia/maia.json`](./.maia/maia.json) — versioned project intent.

## Development

Use the repository-pinned Node and pnpm versions.

```sh
pnpm install
pnpm check:quality
pnpm test
```

The shared TypeScript baseline is `@vllnt/typescript`; ESLint extends `@vllnt/eslint-config` and allows zero warnings. Effect is the default runtime for application and service logic.

## Security posture

- The node binds to loopback by default.
- Secrets, runtime databases, credentials, recordings, and transcripts are not versioned project intent.
- Consequential mutations use preview, explicit confirmation, compare-and-set or idempotency, and receipts.
- Missing identity, policy, revision, ownership, or evidence fails closed.
- A worktree is not a sandbox, and Pi does not provide one implicitly.

## License

Pre-release repository; package licenses are recorded in generated release artifacts and third-party notices.
