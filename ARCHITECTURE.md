# Architecture

A one-page map for a newcomer. The
[architecture page](https://maia-os.vllnt.com/en/docs/architecture) has
the full design; [`AGENTS.md`](./AGENTS.md) has the rules every change
follows.

## The pieces

This map shows the design. What each part ships today, and at which
status, is in the [status table](./README.md#status).

```text
 maia CLI      web UI          desktop shell
 (apps/cli)    (apps/web)      (apps/desktop, hosts apps/web)
     \             |              /
      +------- @maiaos/sdk ------+     typed operations only
                   |
              Maia Node                owns all state
           (services/node)
                   |
     workers: coding-agent CLIs and maia agent,
     each Session in its own Git worktree
```

- **Maia Node** (`services/node`): one process per machine and profile.
  It owns Projects, Sessions, turns, worker accounts, durable state, event
  order and receipts, and it listens on loopback by default.
- **SDK** (`packages/sdk`): the one request boundary for TypeScript
  clients. It sends typed operations to a Node and holds no business
  logic.
- **CLI** (`apps/cli`): the `maia` command and its MCP server, the first
  complete client.
- **Web UI** (`apps/web`): the one product UI. It reads and writes
  through the SDK like every other client.
- **Desktop shell** (`apps/desktop`, source candidate): a native host
  for a static export of `apps/web`; host chrome and native capabilities
  may differ, the pages do not. A mobile shell is planned on the same
  pattern.
- **Workers**: supported coding-agent CLIs and `maia agent`
  (`packages/agent`). A worker is disposable capacity; it owns no truth.

## Who owns state

The Node, alone. It validates, authorizes, stores and orders everything.
Clients are replaceable projections: a cached client value never
overwrites newer Node state. Versioned intent (rules, Skills, routines)
lives in `.maia` folders; runtime state and secrets never do.

A consequential change follows one path: preview, explicit confirmation,
compare-and-set with an idempotency key, then a receipt.

## One operation contract

`packages/protocol` is the registry of every operation: its ID, schemas,
risk class, authorization scope, errors, events and receipt. The SDK,
the CLI commands, the Node handlers and the MCP and agent tools come from
that registry or are checked against it
(`scripts/quality/registry-parity.mjs`). A new operation starts there.
See the [contracts reference](https://maia-os.vllnt.com/en/docs/reference/contracts).

## Folder map

- `apps/`: clients and shells: `cli`, `web`, `desktop`, `panel` (the web
  panel a Node serves) and `client` (the shared app client, no longer
  developed as a second UI).
- `packages/`: shared libraries: `protocol`, `sdk`, `client-core`,
  `web-ui` and `agent`.
- `services/`: `node`, Maia Node.
- `crates/`: where new Rust crates go (the terminal screen engine and
  the native process host); none exists yet.
- `docs/`: the public documentation, as MDX pages.
- `plugins/`: the coding-agent plugin with the Maia Skills.
- `scripts/`: repository tooling, quality checks and release scripts.

Each component has a README; the [README](./README.md#repository-map)
lists them. Source layout inside a package follows
[source organization](./docs/contributing/source-organization.mdx).

## Read next

- [Node architecture](https://maia-os.vllnt.com/en/docs/maia-node/architecture)
- [Agent architecture](https://maia-os.vllnt.com/en/docs/maia-agent/architecture)
- [Swarm architecture](https://maia-os.vllnt.com/en/docs/maia-swarm/architecture)
- [Clients architecture](https://maia-os.vllnt.com/en/docs/clients/architecture)
- [CLI reference](https://maia-os.vllnt.com/en/docs/reference/cli)
- [Development guide](./docs/contributing/development.mdx)
