# `@maiaos/agent`

[![npm canary](https://img.shields.io/npm/v/@maiaos/agent/canary?label=npm%20canary)](https://www.npmjs.com/package/@maiaos/agent)

Maia's own AI coding agent, `maia agent`, and the managed Pi worker that Maia
Node runs, both built on the official
[`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
SDK.

`maia agent` is Pi rebranded for Maia, not a different agent interface: Pi
supplies the agent loop, models, providers, compaction, steering, TUI, sessions
and extensions. Maia adds Maia-owned paths and credentials, digest-pinned
project resources, a few reviewed built-ins, and the boundary to Maia Node. Use
it as an interactive coding agent, or embed the package when you build on the
same harness. It never invokes an installed `pi` executable or reads `~/.pi`.

## Install

`maia agent` ships with the [`maia` CLI](../../apps/cli/README.md). The library
is published for installation testing:

```sh
pnpm add @maiaos/agent@canary
```

Canary builds are not release-qualified and can lag the source; npm's
automatic `latest` tag also points at a canary build.

## Example

```sh
maia agent                     # interactive session; type /login to sign in
maia agent --print --no-session -- "Explain this repository"
maia agent --json-events --no-session -- "Review the current diff"
maia agent -e <path-to-extension.ts>        # load one extension explicitly
maia agent extension digest <extension-path> # digest to pin in .maia/maia.json
```

## Key concepts

- **Pi extensions, unchanged.** Extensions use the upstream Pi API to register
  tools, slash commands, CLI flags, shortcuts, renderers, providers and
  lifecycle hooks. There is no Maia-specific plugin API.
- **Resources.** The agent loads project extensions only when they are listed
  and digest-pinned in `.maia/maia.json`, then reviewed Maia built-ins. `-ne`
  (`--no-extensions`) keeps Pi's meaning: skip discovered extensions, while an
  explicit `-e` path still loads. Skills and `AGENTS.md` stay available.
- **Built-ins.** A destructive-command guard, bounds on Pi's `find` and
  `grep`, task and goal state keyed by the durable Maia Session, and
  Session-owned background processes stopped at shutdown. Pi's `find` and
  `grep` stay inactive. The standalone `maia agent` adds `/goal` and `/tasks`,
  a bounded goal and open-task section in the system prompt, and a name for an
  unnamed session taken from its first request.
- **Credentials.** Provider credentials live in Maia's `auth.json` under
  `MAIA_HOME` (default `~/.maia`), one per provider; `maia login <provider>`
  uses Pi's own sign-in. `MAIA_AGENT_HOME` moves only the agent directory.
- **Offline by default.** Every entry sets `PI_OFFLINE=1` and
  `PI_SKIP_VERSION_CHECK=1`, which stop Pi's update, telemetry and tool
  download traffic but not the model provider you select. Embed the package in
  a process dedicated to the agent.
- **Managed worker.** The `maia-agent-worker` binary speaks a versioned,
  bounded NDJSON protocol to Maia Node. It keeps Pi state in memory, receives
  durable history from the Node, and holds a leased provider credential only in
  memory.

Project extension code runs with the agent process's operating-system
permissions; review it before pinning its digest. Extensions cannot bypass the
Node's authorization, confirmation, compare-and-set, idempotency or receipts.

## Status

`maia agent` and its built-ins are implemented source candidates. Running Maia
Agent as a general Node worker for swarms (bound Agent definitions with granted
tools) is planned; bound activation is denied today. A Node-attached
`maia session attach` renderer is planned with live streaming (S12). Replacing
a full daily Pi harness is tracked as
[R11](../../docs/maia-agent/pi-harness-migration.md).

## How it fits in Maia

The CLI runs `maia agent` locally without a Node. Maia Node launches
`maia-agent-worker` out of process for managed Pi Sessions and stays the
authority for Sessions, credential leases and receipts. Swarm scheduling,
account pools and recursive orchestration belong to Maia Node and Skills, not
to this package. See the [Agent architecture](../../docs/maia-agent/architecture.md).

## Provenance

The destructive-command guard, the `find` and `grep` bounds, `/goal`, `/tasks`,
the goal and task prompt sections, session naming and the tool-metadata
contract test are reviewed ports from `vllnt/pi-config` at commit `b90808fb`
([D-069](../../docs/decisions.md#d-069)); each file names its source in a
header comment, and the [port record](../../docs/maia-agent/pi-harness-port.md)
lists every source extension and where it belongs in Maia. The task, goal and
process tools are reduced Maia implementations informed by the reviewed
`pi-tasks`, `pi-goal` and `pi-daemon` contracts.

## Development

```sh
pnpm --filter @maiaos/agent build
pnpm --filter @maiaos/agent lint
pnpm --filter @maiaos/agent typecheck
pnpm --filter @maiaos/agent test
```

## Documentation

- [Maia Agent architecture](../../docs/maia-agent/architecture.md)
- [Pi harness migration (R11)](../../docs/maia-agent/pi-harness-migration.md)
- [Providers and login](../../docs/providers/architecture.md)

## License

No license has been published yet. All rights reserved.
