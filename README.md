# Maia OS

[![CI](https://github.com/maiaos/maiaos/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/maiaos/maiaos/actions/workflows/ci.yml)

Maia OS is a primitive-first coordination layer for swarms of AI coding agents.
One Maia Node per machine is the single source of truth for Sessions, turns,
accounts, events and receipts. Claude Code, Codex or a person drives it through
deterministic tools: the `maia` CLI, the `@maiaos/sdk` TypeScript SDK and the
`maia mcp` MCP server. Multi-agent orchestration lives in Skills, not in a
hidden planner.

Maia is for developers who run several Claude Code and Codex sessions at once
and want one place to start them, send them work, wait for their results, watch
their health and stop them, with durable history and a receipt for every
change.

The longer-term direction is a coordination hub through which any agent or
harness communicates with any other. Version 1 focuses on one person's swarms,
built so that path stays open; see [Direction](#direction-an-agent-hub).

> **Pre-release.** "Implemented" below means built and tested in this
> repository as a source candidate, not release-qualified. Only canary builds
> are published to npm, and npm's `latest` tag also points at one. Run Maia from
> a source checkout.

## Status

| Capability                                                                                                                                         | Status                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Maia Node: SQLite state, authenticated loopback HTTP API, ordered events, receipts and restart recovery                                            | Implemented (source candidate) |
| Worker Sessions for Claude Code (Agent SDK) and Codex (`codex app-server`), read-only in a Maia-created Git worktree                               | Implemented (source candidate) |
| `maia login`: one sign-in for worker accounts and model providers; `session create --executor` picks the account with most usage left              | Implemented (source candidate) |
| Fan-out and join: `session create`, `start`, `stop`, `resume`, `observe`; `session turn send`, `wait`, `interrupt`                                 | Implemented (source candidate) |
| `maia mcp`: coordinator tools generated from the protocol registry; the `maia` plugin and its `maia-orchestration` Skill for Claude Code and Codex | Implemented (source candidate) |
| `maia agent`: Maia's own interactive coding agent on the official Pi SDK                                                                           | Implemented (source candidate) |
| Native process hosts: macOS (cooperative) and Linux (cgroup v2 with Landlock and seccomp); Windows is unsupported in v1                            | Implemented (source candidate) |
| Desktop app (Tauri) and shared Expo client: live Session list and Node status; not packaged or signed                                              | Implemented (source candidate) |
| Advisory port and lock leases for agents sharing one machine (S16)                                                                                 | In progress                    |
| Live Session streaming and `maia session attach` (S12); host and agent observability (S15)                                                         | Planned                        |
| Run ledger (S19), agent messaging (S17), roles and guards (S18), emergency hold (S20)                                                              | Planned                        |
| Coding workers with write access and review (S5); one harness configurator for Claude Code, Codex, Pi and Cursor (S13); Skills (S22)               | Planned                        |
| Fleet setup over SSH (S14); release channels, installer and `maia update` (RL0–RL5); Maia Agent as a Node worker                                   | Planned                        |
| Organization agent hub: team Workspaces, principals and grants, A2A interop, Control and Execution Nodes                                           | Designed, planned              |

The [roadmap](./ROADMAP.md#v1-external-brain-and-vendor-executors) tracks each
slice and its acceptance criteria.

## Quick start

You need Node.js 24.19.0, pnpm 11.20.0, macOS or Linux, and Claude Code or the
Codex CLI for workers.

### 1. Set up a checkout

```sh
git clone https://github.com/maiaos/maiaos.git
cd maiaos
pnpm dev:setup    # frozen install, Desktop Rust toolchain, Git hooks
pnpm dev:doctor   # checks the toolchain, hooks, CLI shim and dev isolation
pnpm dev:cli      # installs ~/.local/bin/maia for this checkout
```

`pnpm dev:cli` prints the `export PATH` line to add when `~/.local/bin` is not
on your `PATH`.

### 2. Run a Node in an isolated worktree

`pnpm dev:node` runs only in a dev worktree, which has its own Maia profile and
`MAIA_HOME`, so it never reads or writes your real `~/.maia`.

```sh
pnpm dev:worktree create try-maia
cd ../maiaos-worktrees/try-maia
pnpm dev:node     # builds this worktree's Node and runs it in the foreground
```

That Node serves `maia` only inside its worktree. To drive workers from a
Claude Code or Codex session started in another repository, run a Node on
your real profile (`~/.maia`) from the main checkout instead:

```sh
pnpm --filter "@maiaos/node..." build
node services/node/dist/bin/maia-node.mjs --desktop
```

### 3. Sign in and check

In a second terminal, in the same worktree (`maia` runs the checkout around
your working directory; `pnpm maia <args>` works without installing):

```sh
maia status                          # the Node reports ready (maia doctor checks more)
maia login                           # lists worker accounts and model providers
maia login claude                    # or: maia login codex
maia integration plan claude-code    # a person approves the vendor executable
maia integration apply claude-code --plan <plan-id>   # same for: codex
maia project register <path-to-repository>   # returns a projectId and a workspaceId
```

Maia never reads or stores the vendor credential: `maia login claude` and
`maia login codex` run the vendor's own sign-in for a Maia-managed account
root.

### 4. Drive Maia from Claude Code or Codex

The [`maia` plugin](./plugins/maia) gives Claude Code and Codex the
`maia-orchestration` Skill and starts `maia mcp` as an MCP server. In Claude
Code, load it for one session or install it from the repository's
marketplace:

```sh
claude --plugin-dir /path/to/maiaos/plugins/maia
```

```text
/plugin marketplace add /path/to/maiaos
/plugin install maia@maiaos
```

Codex 0.160 or later installs the same plugin from the same marketplace:

```sh
codex plugin marketplace add /path/to/maiaos
codex plugin add maia@maiaos
codex mcp list                      # lists the maia server
```

Without the plugin command, add the server to `~/.codex/config.toml` and
link the Skill:

```toml
[mcp_servers.maia]
command = "maia"
args = ["mcp"]
```

```sh
mkdir -p ~/.agents/skills
ln -s /path/to/maiaos/plugins/maia/skills/maia-orchestration ~/.agents/skills/maia-orchestration
```

Then ask, for example: "Use Maia to start two Codex and two Claude Code
workers on this Project, ask each one to review a different package, and
report the answers." (In Codex, mention `$maia:maia-orchestration`.) The Skill
creates the Sessions, sends one turn to each, joins them with `turn_wait` and
reads the results; the
[usability audit](./docs/maia-swarm/usability-audit.md) measures that loop.
The same loop works from a shell:

```sh
maia --json session create --workspace <workspace-id> --executor claude-code --command-id create-1
maia --json session start <session-id> --expected-revision 1 --command-id start-1
printf '%s' "Summarize this repository" |
  maia --json session turn send --session <session-id> --prompt-stdin --expected-revision <revision> --command-id send-1
maia --json session turn wait <turn-id> --timeout 10m
maia --json session turn show <turn-id> --include-content
```

### 5. Work in parallel worktrees

Each dev worktree has its own branch, Maia profile, `MAIA_HOME` and Node, so
several people or agents can work side by side:

```sh
pnpm dev:worktree create fix-login   # from HEAD; --base, --branch, --path
pnpm dev:worktree list               # every dev worktree and its Node state
pnpm check:changed                   # fast gate for your changes
pnpm dev:worktree remove fix-login   # from outside the worktree
```

The [development guide](./docs/development.md) covers the daily loop, local
gates, remote dev deployment, CI and troubleshooting.

## How it works

```text
  Claude Code or Codex (brain)            a person
  maia plugin: Skill + MCP tools          terminal or Desktop app
         │                                       │
     maia mcp           maia CLI         Desktop (Tauri) and Expo client
         └──────────────────┼────────────────────┘
                       @maiaos/sdk   (operations from @maiaos/protocol)
                            │  authenticated loopback HTTP
                  Maia Node: one per machine
                  validation · state · events · receipts · accounts
                            │  native process host
             ┌──────────────┴──────────────┐
     Claude Code worker             Codex worker
     (Agent SDK)                    (codex app-server)
     one Git worktree and one named account per Session
```

- **One authority.** Maia Node (one per machine and profile) alone validates, authorizes, stores, executes,
  orders events and writes receipts. It binds to loopback and requires its own
  credential.
- **Deterministic tools.** The CLI, SDK and MCP server expose the same
  operations, generated from or checked against
  [`packages/protocol`](./packages/protocol/README.md). A consequential change
  carries a revision and a command ID, and leaves a receipt, so a retry never
  acts twice.
- **Orchestration in Skills.** A brain combines create, start, send, wait,
  observe, interrupt, stop and resume. Maia adds no hidden planner or agent
  loop.
- **Clients are projections.** The Desktop app and the Expo client render Node
  state; cached client state never overrides the Node.

[`ARCHITECTURE.md`](./ARCHITECTURE.md) describes ownership, layers and trust
boundaries; the [swarm coordination design](./docs/maia-swarm/coordination.md)
describes the planned primitives and Skills.

## Direction: an agent hub

Maia is built to become the hub through which any agent or harness
communicates with and delegates to any other. An organization runs a Maia Node;
people's agents (Claude Code, Codex, Pi and external A2A agents) connect to it,
and every request carries a Node-stamped identity and passes through grants,
approvals and receipts. Version 1 delivers one person's swarms on the same
contracts, so this path stays open. None of the items below is implemented yet.

- **Team Workspaces and Control Nodes** (designed): a Control Node owns durable
  truth for a team Workspace, starting from an explicit first-owner bootstrap.
  See [team Workspaces and Control Nodes](./docs/team-workspaces-and-control-nodes.md).
- **Principals and grants** (designed): every request resolves a server-created
  principal with explicit Project grants; callers can never claim identity,
  operator rights or grants. See
  [identity, authentication and tenancy](./docs/maia-node/architecture.md#identity-authentication-and-tenancy).
- **A2A interop** (planned): A2A v1 is the external agent boundary. Each
  accepted A2A task maps to one durable Maia task, and peers never receive
  worker leases or mutation authority.
- **Multi-Node and Execution Nodes** (planned): one Control Node places work on
  enrolled Execution Nodes, such as your computer and a VPS, through one-time
  pairing and Node-issued certificates; tailnet reachability never replaces
  Maia authentication.

The roadmap tracks this as
[Direction: an organization's agent hub](./ROADMAP.md#direction-an-organizations-agent-hub).

## Safety

- Workers are read-only today. Codex runs under a Maia permission profile and
  Claude Code under a path-checking hook, which deny reads of other folders and
  of other accounts' credentials. A macOS spike qualified both; neither is a
  sandbox, and Codex can still reach `/tmp`.
- A process host bounds a worker's process tree, not the user: workers run as
  your operating-system user. A worktree is not a sandbox.
- Every mutation checks a revision or command ID and returns a receipt.
  Project and container metadata, agent permissions, integration plans and the
  voice relay also need a preview and an explicit confirmation. Only a person
  approves vendor executables, signs accounts in and confirms.
- Secrets, runtime databases, credentials and transcripts are never versioned.

[`SECURITY.md`](./SECURITY.md) has the reporting policy and security
invariants.

## Repository map

| Path                                                       | What it is                                                                  |
| ---------------------------------------------------------- | --------------------------------------------------------------------------- |
| [`apps/cli`](./apps/cli/README.md)                         | `@maiaos/cli`: the `maia` command, MCP server and first complete client     |
| [`apps/desktop`](./apps/desktop/README.md)                 | Tauri desktop app hosting the shared client                                 |
| [`apps/client`](./apps/client/README.md)                   | Shared Expo application for Desktop, iOS and Android                        |
| [`apps/site`](./apps/site/README.md)                       | Public documentation and marketing site                                     |
| [`packages/protocol`](./packages/protocol/README.md)       | `@maiaos/protocol`: operation registry, Effect schemas, errors, receipts    |
| [`packages/sdk`](./packages/sdk/README.md)                 | `@maiaos/sdk`: typed TypeScript client for Maia Node                        |
| [`packages/agent`](./packages/agent/README.md)             | `@maiaos/agent`: `maia agent` and the managed worker on the official Pi SDK |
| [`packages/client-core`](./packages/client-core/README.md) | Platform-neutral client use cases between renderers and the SDK             |
| [`services/node`](./services/node/README.md)               | `@maiaos/node`: Maia Node, the local authority                              |
| [`plugins/maia`](./plugins/maia)                           | Claude Code plugin: `maia-orchestration` Skill and `maia mcp`               |

## Documentation

- [Documentation index](./docs/README.md)
- [Roadmap](./ROADMAP.md): what is implemented, in progress and planned
- [Development guide](./docs/development.md): setup, worktrees, gates and CI
- [Release, update and compatibility](./docs/release.md): channels and the
  planned installer
- [External brain and vendor executors](./docs/maia-swarm/external-executors.md):
  v1 decisions and evidence
- [CLI reference](./docs/reference/cli.md) and
  [normative contracts](./docs/reference/contracts.md)
- [Security policy](./SECURITY.md)

## Contributing

Read [`AGENTS.md`](./AGENTS.md) and the
[development guide](./docs/development.md) first. Commits follow Conventional
Commits, and `pnpm check:changed` runs the checks your change can affect.

## License

No license has been published yet. All rights reserved.
