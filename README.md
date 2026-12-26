# Maia OS

Maia OS is an AI operating system for organizations: the software core that
runs a company's agents, workflows, configuration and policy on infrastructure
it controls. Each Maia Node is the source of truth for the work on its
machine. The CLI, SDK, MCP server and apps are replaceable clients. Claude
Code, Codex and Maia's own agent do the work.

**Primary goal:** give people and agents every primitive they need to work
together at full speed. Maia runs the work, routes every message, traces
every action and enforces every policy, so people set the intent and the
rules and agents carry them out.

## What we are building

These are the design rules every change follows.
[Release status](#release-status) says how much of each ships today.

- **One authority per machine.** Each Node validates and authorizes
  operations, stores Session state, issues receipts and orders events.
  Clients and workers can be replaced without losing that state.
- **A small set of primitives.** Sessions and their turns, receipts,
  Routines, Skills, the agent work board, the person inbox and secrets an
  agent asks for by name. Features compose these primitives instead of
  adding hidden planners or workflow engines.
- **One operation contract.** `packages/protocol` is the registry of every
  operation: its ID, schemas, risk, authorization scope, errors and
  receipt. The SDK, CLI, Node handlers and MCP and agent tools come from it
  or are checked against it (`scripts/quality/registry/registry-parity.mjs`).
- **Preview, confirm, receipt.** A consequential change shows a preview,
  waits for an explicit confirmation, applies once with an idempotency key
  and leaves a receipt.
- **One UI.** `apps/web` is the UI of every client. The desktop and mobile
  apps are native shells that host it; pages and layout do not fork by
  platform.
- **Local first, on infrastructure you control.** The Node listens on
  loopback by default. A private-network listener stays off until a person
  confirms one private address and port. The Node never binds a wildcard
  or public address.
- **Nodes work independently.** Each Node can run on its own. Today,
  your `maia` command can reach other Nodes over SSH or by pairing and
  ask each one directly about its Projects and Sessions.
- **Reuse, don't reinvent.** Each Session works in its own Git worktree.
  Workers are the official coding-agent CLIs, run with your own login and
  configuration, and `maia agent` is built on the official Pi packages.

```text
 maia CLI      web UI         desktop and mobile shells
 (apps/cli)    (apps/web)     (host apps/web)
     \             |              /
      +------- @maiaos/sdk ------+       typed operations only
                   |
               Maia Node                 local state, loopback by default
            (services/node)
                   |
            process host                 starts and contains workers
                   |
     workers: Claude Code, Codex and maia agent,
     each Session in its own Git worktree
```

The Node alone validates, authorizes, stores and orders; a cached client
value never overwrites newer Node state. Versioned intent (rules, Skills,
routines) lives in `.maia` folders; runtime state and secrets never do.
The [architecture page](https://maia-os.vllnt.com/en/docs/architecture)
has the full design, with the
[Node](https://maia-os.vllnt.com/en/docs/maia-node/architecture),
[agent](https://maia-os.vllnt.com/en/docs/maia-agent/architecture),
[swarm](https://maia-os.vllnt.com/en/docs/maia-swarm/architecture) and
[clients](https://maia-os.vllnt.com/en/docs/clients/architecture) pages.

## Release status

> **Pre-release.** Much of Maia is planned, and "Source candidate" means
> built and tested here but not release-qualified. Maia publishes `canary` builds
> to npm only, and `latest` follows the newest one; Maia has no stable release
> ([D-202](https://maia-os.vllnt.com/en/docs/decisions#d-202)). Install a `canary` build, or run Maia from a source
> checkout.

| Area                                                                                                    | Status           |
| ------------------------------------------------------------------------------------------------------- | ---------------- |
| Maia Node, `maia` CLI, SDK and `maia mcp`: Sessions, turns, receipts, worker accounts, holds and guards | Source candidate |
| Claude Code and Codex workers in Git worktrees; `maia agent` on the official Pi SDK                     | Source candidate |
| Project Agent definitions; cron, once, interval and event Routines with signed inbound triggers         | Source candidate |
| Agent work board, person inbox and secrets an agent asks for by name                                    | Source candidate |
| Remote Nodes over SSH and paired Nodes; macOS and Linux process hosts                                   | Source candidate |
| `maia node update`: check, install, pause, resume and roll back a Node's release                        | Source candidate |
| Web app (`apps/web`) and the Desktop shell (Tauri) that hosts it; the Node's local web panel            | Source candidate |
| iOS shell (`apps/client`) hosting `apps/web` in the simulator only                                      | Source candidate |
| Workspace Agents, multi-step Routines, organizations, enterprise controls, installer, `maia update`     | Planned          |

`maia help --json` reports which commands are implemented.

## Platforms

- The Node and the CLI: macOS on Apple silicon, or Linux x64. A canary
  built without a macOS runner carries the Linux process host alone, so it
  does not run on macOS.
- The Desktop app: Apple silicon Macs, built from source for now.
- The iOS shell: the simulator only.
- Windows is not supported.

## Prerequisites

- Node.js 24.22.1 and pnpm.
- A Git repository for the Project.
- Claude Code or the Codex CLI, installed and signed in.
- On Linux, a umask of `022` in the shell you install from, and pnpm's
  `clone-or-copy` import method: the Node refuses a package file another user
  could rewrite and a process host file with a second hard link. The
  [install page](./docs/getting-started/install.mdx) says why.

## Quick start

The [quick start](./docs/getting-started/quick-start.mdx) takes you from nothing
to a running Session and explains each step. In short:

```sh
umask 022                                                       # Linux only, in this shell, before the install
pnpm config set package-import-method clone-or-copy --global    # Linux only, once, before the install
pnpm add -g --ignore-scripts --config.package-import-method=copy --config.minimum-release-age-exclude='@maiaos/*' @maiaos/cli@canary @maiaos/node@canary
cd <path-to-your-repository>
maia node start            # starts the Node in the background, waits until ready
maia setup --yes           # a worker account per signed-in CLI, and this repository as a Project
maia session create --base HEAD --harness claude-code --text 'Describe this repository in five lines.'
```

What you should see:

- `maia node start` prints `Started the Node of profile default`, or says the
  Node already runs.
- `maia setup --yes` prints one line per worker account and one per Project
  step, each with its receipt; run again, it prints `Already set up.`
- `maia session create` prints the `stage` it reached, the `session` ID and the
  `turn` ID. The stage `sent` means the Session started and got its first
  message; `maia session attach <session-id>` follows the answer.

The first two lines matter on Linux only (see [Prerequisites](#prerequisites)). If the last
command reports an unknown option, the installed build is older; the quick
start names the earlier option names. To drive Maia from Claude Code or Codex,
see the
[coordinator plugin](https://maia-os.vllnt.com/en/docs/maia-swarm/external-executors#coordinator-plugin-and-maia-mcp).

## Repository map

| Path                                                                           | What it is                                                              |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| [`apps/cli`](./apps/cli/README.md)                                             | `@maiaos/cli`: the `maia` command and MCP server                        |
| [`apps/desktop`](./apps/desktop/README.md)                                     | Tauri desktop shell hosting the web UI's static export                  |
| [`apps/client`](./apps/client/README.md)                                       | The iOS shell: a native host for the web UI's static export             |
| [`apps/panel`](./apps/panel/README.md)                                         | `@maiaos/panel`: the local web panel a Node serves                      |
| [`apps/web`](./apps/web/README.md)                                             | `@maiaos/web`: the Maia web app                                         |
| [`packages/protocol`](./packages/protocol/README.md)                           | `@maiaos/protocol`: operation registry, schemas, errors, receipts       |
| [`packages/sdk`](./packages/sdk/README.md)                                     | `@maiaos/sdk`: typed TypeScript client for Maia Node                    |
| [`packages/agent`](./packages/agent/README.md)                                 | `@maiaos/agent`: `maia agent` and the managed worker                    |
| [`packages/client-core`](./packages/client-core/README.md)                     | `@maiaos/client-core`: client use cases between renderers and the SDK   |
| [`packages/web-ui`](./packages/web-ui/README.md)                               | `@maiaos/web-ui`: shared web screens                                    |
| [`services/node`](./services/node/README.md)                                   | `@maiaos/node`: Maia Node, the local authority                          |
| [`services/host-prototype`](./services/host-prototype/README.md)               | Private prototype of the host process, evidence for the native build    |
| [`services/model-proxy-prototype`](./services/model-proxy-prototype/README.md) | Private prototype of the model proxy, evidence for the native build     |
| [`extensions`](./extensions/README.md)                                         | `@maiaos/extensions`: the default extensions, UI specs over the catalog |
| [`plugins/maia`](./plugins/maia)                                               | Claude Code and Codex plugin: `maia-orchestration` Skill and `maia mcp` |
| [`crates/maia-screen`](./crates/maia-screen)                                   | Rust terminal screen engine                                             |
| [`docs`](./docs/index.mdx)                                                     | The public documentation, as MDX pages                                  |
| [`scripts`](./scripts/README.md)                                               | Repository tooling, quality checks and release scripts                  |

## Documentation

Documentation is authored as MDX in [`docs/`](./docs/index.mdx) and imported by
the Maia site per release tag:

- [Documentation](https://maia-os.vllnt.com/en/docs)
- [Changelog](https://maia-os.vllnt.com/en/changelog)

### For AI tools

- [`llms.txt`](./llms.txt): an index of the documentation and the component
  READMEs, one line each. `node scripts/quality/documentation/llms-files.mjs --full <path>`
  writes that index followed by the full text of every docs page.
- [`AGENTS.md`](./AGENTS.md): the rules for every change, with the
  documentation and component maps.
- [`docs/index.mdx`](./docs/index.mdx): what Maia is, what works today and
  where to start.

## Contributing

For questions and bug reports, see [`SUPPORT.md`](./.github/SUPPORT.md).
Read [`CONTRIBUTING.md`](./.github/CONTRIBUTING.md) and [`AGENTS.md`](./AGENTS.md) first.
To run Maia from a source checkout, follow
[Run Maia from a source checkout](./docs/contributing/development.mdx#run-maia-from-a-source-checkout)
in the development guide, which also covers the daily loop, local gates, CI and
troubleshooting.

## Security

Report vulnerabilities as described in [`SECURITY.md`](./.github/SECURITY.md), which
also lists the security guarantees and known limits. Workers run as your
operating-system user: a worktree is not a sandbox.

Remote Node access and enrollment, including pairing, fall outside the
security policy's supported scope today. The private-network listener
uses cleartext HTTP. Use it only over an encrypted overlay or on a trusted
network segment.

## License

Maia is licensed under the [MIT License](./LICENSE).
