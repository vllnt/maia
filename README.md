# Maia OS

Maia OS is an AI operating system for organizations: the software core that
runs a company's agents, workflows, configuration and policy on infrastructure
it controls. One Maia Node is the single source of truth. The CLI, SDK, MCP
server and apps are replaceable clients, and Claude Code, Codex and Maia's own
agent do the work as workers.

**Primary goal:** give people and agents every primitive they need to work
together at full speed. Maia runs the work, routes every message, traces
every action and enforces every policy, so people set the intent and the
rules and agents carry them out.

> **Pre-release.** Most of the roadmap is planned, and "Source candidate" means
> built and tested here but not release-qualified. Maia publishes `canary` builds
> to npm only, and `latest` follows the newest one; Maia has no stable release
> ([D-202](./docs/decisions.md#d-202)). Run Maia from a source checkout.

## Status

| Area                                                                                                    | Status           |
| ------------------------------------------------------------------------------------------------------- | ---------------- |
| Maia Node, `maia` CLI, SDK and `maia mcp`: Sessions, turns, receipts, worker accounts, holds and guards | Source candidate |
| Claude Code and Codex workers in Git worktrees; `maia agent` on the official Pi SDK                     | Source candidate |
| Remote Nodes over SSH; macOS and Linux process hosts (Windows unsupported)                              | Source candidate |
| Desktop (Tauri) and shared Expo client: Session list, live Session view, Node status                    | Source candidate |
| Project Agent definitions and cron Routines                                                             | Source candidate |
| Workspace Agents, multi-step and event Routines, organizations, enterprise controls, installer, updates | Planned          |

The [roadmap](./ROADMAP.md) lists each slice, and `maia help --json` reports
which commands are implemented.

## Quick start

You need Node.js 24.22.1, pnpm 11.20.0, macOS or Linux, and Claude Code or the
Codex CLI for workers.

```sh
git clone https://github.com/vllnt/maia.git
cd maia
pnpm dev:setup                      # frozen install, Desktop Rust toolchain, Git hooks
pnpm dev:doctor                     # checks the toolchain, hooks and dev isolation
pnpm dev:cli                        # installs ~/.local/bin/maia for this checkout
pnpm dev:worktree create try-maia   # an isolated worktree with its own profile and port block
cd ../maia-worktrees/try-maia
pnpm dev:node                       # builds and runs a Node in the foreground
```

In a second terminal, in the same worktree:

```sh
maia status                                  # the Node reports ready
maia login claude                            # or: maia login codex
maia integration plan claude-code            # a person approves the vendor executable
maia integration apply claude-code --plan <plan-id>
maia project register <path-to-repository>   # returns a projectId and a workspaceId
```

`pnpm dev:node` runs only in a dev worktree and never touches your real
`~/.maia`. To drive Maia from Claude Code or Codex, see the
[coordinator plugin](./docs/maia-swarm/external-executors.md#coordinator-plugin-and-maia-mcp).
The [development guide](./docs/development.md) covers the daily loop, local
gates, CI and troubleshooting.

## Repository map

| Path                                                       | What it is                                                              |
| ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| [`apps/cli`](./apps/cli/README.md)                         | `@maiaos/cli`: the `maia` command and MCP server                        |
| [`apps/desktop`](./apps/desktop/README.md)                 | Tauri desktop app hosting the shared client                             |
| [`apps/client`](./apps/client/README.md)                   | Shared Expo application for Desktop, iOS and Android                    |
| [`apps/site`](./apps/site/README.md)                       | Public documentation and marketing site                                 |
| [`packages/protocol`](./packages/protocol/README.md)       | `@maiaos/protocol`: operation registry, schemas, errors, receipts       |
| [`packages/sdk`](./packages/sdk/README.md)                 | `@maiaos/sdk`: typed TypeScript client for Maia Node                    |
| [`packages/agent`](./packages/agent/README.md)             | `@maiaos/agent`: `maia agent` and the managed worker                    |
| [`packages/client-core`](./packages/client-core/README.md) | `@maiaos/client-core`: client use cases between renderers and the SDK   |
| [`services/node`](./services/node/README.md)               | `@maiaos/node`: Maia Node, the local authority                          |
| [`plugins/maia`](./plugins/maia)                           | Claude Code and Codex plugin: `maia-orchestration` Skill and `maia mcp` |

## Documentation

- [Documentation index](./docs/README.md)
- [Architecture](./ARCHITECTURE.md) and [roadmap](./ROADMAP.md)
- [CLI reference](./docs/reference/cli.md) and
  [normative contracts](./docs/reference/contracts.md)
- [Release channels](./docs/release.md)
- [Decision log](./docs/decisions.md)

## Security

Report vulnerabilities as described in [`SECURITY.md`](./SECURITY.md), which
also lists the security guarantees and known limits. Workers run as your
operating-system user: a worktree is not a sandbox.

## Contributing

Read [`AGENTS.md`](./AGENTS.md) and the
[development guide](./docs/development.md) first. Commits follow Conventional
Commits, and `pnpm check:changed` runs the checks your change can affect.

## License

No license has been published yet. All rights reserved.
