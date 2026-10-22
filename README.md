# Maia OS

[![CI](https://github.com/maiaos/maiaos/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/maiaos/maiaos/actions/workflows/ci.yml)

Maia OS is an AI operating system for organizations: the software core that
runs a company's agents, workflows, configuration and policy on
infrastructure it controls. Think of it as a next-generation ERP built on
agents rather than forms.

> **Pre-release.** Most of the vision below is planned. "Source candidate" in
> the [status](#status) table means built and tested in this repository, not
> release-qualified. npm holds nightly and canary pre-releases, no stable
> release ([D-132](./docs/decisions.md#d-132)). Run Maia from a source checkout.

## Vision

- **The core of an organization.** Agents, Routines and tasks do the work as
  governed workflows. Evaluators, scorers and routers sort, rank and route it
  instead of people doing that in a chat. Every configuration and policy
  change is previewed, confirmed and recorded with a receipt.
- **Enterprise first.** Identity, multiple people and teams with roles,
  audit, policy and security built for certification are the foundation,
  not an add-on.
- **Simple at any size.** One console, sensible defaults and templates: a
  five-person team starts from the defaults, and a large enterprise grows
  the same model instead of buying a second product.
- **Agents first, people on top.** Every operation a person can run, an agent
  can preview or request through the CLI, SDK, MCP server and API, within its
  grants; only a person, or a standing approval that person set, confirms a
  consequential change. Every operation ships in the CLI first; Desktop, web and
  mobile follow on the same operations. People do not operate the plumbing: they
  work through the apps or their personal agent.
- **A personal agent for power users.** One chat, by text or voice, that
  manages a person's Workspaces and Projects and hands the work to the right
  agents. It is built for power users who want control, not as a mass-market
  chat app.
- **Gets better by itself.** Beyond refining Skills and Routines, decisions
  and usage become datasets that tune an organization's own models for its
  agents, evaluators and routers.
- **Open to any harness and model.** Claude Code, Codex, Pi and Maia's own
  agent today, more over time; closed frontier, open-weight and custom
  models.
- **Yours.** Self-hosted on your computers and servers: one Maia Node is the
  single source of truth, and clients, agents and harnesses are replaceable.

The [roadmap](./ROADMAP.md#delivery-plan) orders the work: the foundation in
flight, then enterprise controls, workflows, evaluation, execution at scale,
the human layer, and release.

## Status

| Capability                                                                                                                                                              | Status                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Maia Node: SQLite state, authenticated loopback HTTP API, ordered events, receipts and restart recovery                                                                 | Source candidate            |
| Claude Code (Agent SDK) and Codex (`codex app-server`) workers in a Maia-created Git worktree, reading and coding profiles (S5)                                         | Source candidate            |
| `maia login`: one sign-in for worker accounts and model providers; gateway Connections with a custom base URL (S24)                                                     | Source candidate            |
| Fan-out and join: `session create`, `start`, `stop`, `resume`, `observe`; `session turn send`, `wait`, `interrupt`                                                      | Source candidate            |
| `maia mcp`: coordinator tools generated from the protocol registry; the `maia` plugin and its `maia-orchestration` Skill                                                | Source candidate            |
| `maia agent`: Maia's own interactive coding agent on the official Pi SDK                                                                                                | Source candidate            |
| Native process hosts: macOS (cooperative) and Linux (cgroup v2 with Landlock and seccomp); Windows is unsupported                                                       | Source candidate            |
| Live Session streaming and `maia session attach` (S12); worker credentials and guards (S18); Run ledger (S19); worker Skill (S22)                                       | Source candidate            |
| Remote Nodes over SSH: `maia node install`, `list`, `remove` and `--node` (S10, S14); holds of a Project or account (S20)                                               | Source candidate            |
| Desktop app (Tauri) and shared Expo client: Session list, live Session view and Node status; not packaged or signed                                                     | Source candidate            |
| Port leases (S16); `lock` leases, observability (S15), agent messaging (S17) and the harness configurator (S13)                                                         | Port leases done; rest next |
| Agents, Routines, triggers, nested tasks, goals, budgets, pause and resume, tool connections, notifications, extensions (GitHub first) and the personal agent (S48–S73) | Planned                     |
| Maia builds Maia: parallel lanes without shared-file conflicts (PD0), self-hosting (SH0–SH3)                                                                            | Planned                     |
| Agent gates: one machine-readable verify command, CI security, budgets and evidence (DX1–DX7)                                                                           | Planned                     |
| Full Desktop app: minimal, keyboard-only use, performance gates (DP2)                                                                                                   | Planned                     |
| Organizations: people, teams, roles, SSO, approvals, audit, data controls (ORG1–ORG7)                                                                                   | Planned                     |
| Enterprise controls: supply chain, product controls, AI governance, policy, certification (E1–E5)                                                                       | Planned                     |
| Release channels, installer, `maia update`, seamless updates and Windows clients (RL0–RL7); Execution Nodes (MN0–MN5)                                                   | Planned                     |

## Quick start

You need Node.js 24.22.1, pnpm 11.20.0, macOS or Linux, and Claude Code or the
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

## Safety

- Reading workers only read their worktree. Coding workers also edit files
  and run commands there: Codex under Maia's write profile, Claude Code with
  Bash inside its sandbox and a guard on file paths; a path outside the
  worktree needs a person's yes.
- A process host bounds a worker's process tree, not the user: workers run as
  your operating-system user. A worktree is not a sandbox, and Claude Code's
  file tools run outside its sandbox (see the known limits in `SECURITY.md`).
- Every mutation checks a revision or command ID and returns a receipt.
  Consequential changes also need a preview and an explicit confirmation.
  Only a person approves vendor executables, signs accounts in and confirms.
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
- [Roadmap](./ROADMAP.md): the delivery plan, in priority order
- [Enterprise readiness plan](./docs/enterprise-readiness.md): standards,
  gaps and certification order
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
