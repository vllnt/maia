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
> ([D-202](https://maia-os.vllnt.com/en/docs/decisions#d-202)). Install a `canary` build, or run Maia from a source
> checkout.

## Status

| Area                                                                                                    | Status           |
| ------------------------------------------------------------------------------------------------------- | ---------------- |
| Maia Node, `maia` CLI, SDK and `maia mcp`: Sessions, turns, receipts, worker accounts, holds and guards | Source candidate |
| Claude Code and Codex workers in Git worktrees; `maia agent` on the official Pi SDK                     | Source candidate |
| Remote Nodes over SSH; macOS and Linux process hosts (Windows unsupported)                              | Source candidate |
| Desktop (Tauri) and shared Expo client: Session list, live Session view, Node status                    | Source candidate |
| Project Agent definitions and cron, once, interval and event Routines                                   | Source candidate |
| `maia node update`: check, install, pause, resume and roll back a Node's release                        | Source candidate |
| Workspace Agents, multi-step Routines, organizations, enterprise controls, installer, `maia update`     | Planned          |

The [roadmap](./ROADMAP.md) lists each slice, and
`maia help --json` reports which commands are implemented.

## Quick start

The [quick start](./docs/getting-started/quick-start.mdx) takes you from nothing
to a running Session and explains each step. You need Node.js 24.22.1, pnpm,
macOS or Linux, a Git repository, and Claude Code or the Codex CLI installed
and signed in. In short:

```sh
pnpm add -g @maiaos/cli@canary
pnpm add -g @maiaos/node@canary
maia-node --desktop        # the Node, in the foreground; run the rest in a second terminal
maia setup                 # uses your installed coding-agent CLI as a worker account
maia project register .    # in your repository; prints the project ID
maia connection grant set <account> --project <project-id>
maia session create --project <project-id> --base HEAD --harness claude-code --text 'Describe this repository in five lines.'
```

On Linux, set pnpm's import method before the install; the quick start has the
line. If the last command reports an unknown option, the installed build is
older; the quick start names the earlier option names. To drive Maia from Claude
Code or Codex, see the
[coordinator plugin](https://maia-os.vllnt.com/en/docs/maia-swarm/external-executors#coordinator-plugin-and-maia-mcp).

## Repository map

[`ARCHITECTURE.md`](./ARCHITECTURE.md) explains how these pieces fit
together and who owns state.

| Path                                                       | What it is                                                              |
| ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| [`apps/cli`](./apps/cli/README.md)                         | `@maiaos/cli`: the `maia` command and MCP server                        |
| [`apps/desktop`](./apps/desktop/README.md)                 | Tauri desktop app hosting the shared client                             |
| [`apps/client`](./apps/client/README.md)                   | Shared Expo application for Desktop, iOS and Android                    |
| [`apps/panel`](./apps/panel/README.md)                     | `@maiaos/panel`: the local web panel a Node serves                      |
| [`apps/web`](./apps/web/README.md)                         | `@maiaos/web`: the Maia web app                                         |
| [`packages/protocol`](./packages/protocol/README.md)       | `@maiaos/protocol`: operation registry, schemas, errors, receipts       |
| [`packages/sdk`](./packages/sdk/README.md)                 | `@maiaos/sdk`: typed TypeScript client for Maia Node                    |
| [`packages/agent`](./packages/agent/README.md)             | `@maiaos/agent`: `maia agent` and the managed worker                    |
| [`packages/client-core`](./packages/client-core/README.md) | `@maiaos/client-core`: client use cases between renderers and the SDK   |
| [`packages/web-ui`](./packages/web-ui/README.md)           | `@maiaos/web-ui`: shared web screens                                    |
| [`services/node`](./services/node/README.md)               | `@maiaos/node`: Maia Node, the local authority                          |
| [`plugins/maia`](./plugins/maia)                           | Claude Code and Codex plugin: `maia-orchestration` Skill and `maia mcp` |

## Documentation

Documentation is authored as MDX in [`docs/`](./docs/index.mdx) and imported by
the Maia site per release tag; the roadmap lives in this repository too:

- [Documentation](https://maia-os.vllnt.com/en/docs)
- [Roadmap](./ROADMAP.md)
- [Changelog](https://maia-os.vllnt.com/en/changelog)

## For AI tools

- [`llms.txt`](./llms.txt): an index of the documentation and the component
  READMEs, one line each. `node scripts/quality/llms-files.mjs --full <path>`
  writes that index followed by the full text of every docs page.
- [`AGENTS.md`](./AGENTS.md): the rules for every change, with the
  documentation and component maps.
- [`docs/index.mdx`](./docs/index.mdx): what Maia is, what works today and
  where to start.

## Security

Report vulnerabilities as described in [`SECURITY.md`](./SECURITY.md), which
also lists the security guarantees and known limits. Workers run as your
operating-system user: a worktree is not a sandbox.

## Contributing

For questions and bug reports, see [`SUPPORT.md`](./SUPPORT.md).
Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`AGENTS.md`](./AGENTS.md) first.
To run Maia from a source checkout, follow
[Run Maia from a source checkout](./docs/contributing/development.mdx#run-maia-from-a-source-checkout)
in the development guide, which also covers the daily loop, local gates, CI and
troubleshooting.

## License

Maia is licensed under the [MIT License](./LICENSE).
