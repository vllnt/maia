# `@maiaos/cli`

The `maia` CLI is the reference Maia client and the first complete client target.

This README describes the currently observed implementation. The complete
ready-to-develop command, JSON, and operation target is
[`docs/reference/cli.md`](../../docs/reference/cli.md); shared schemas and
authority rules are in
[`docs/reference/contracts.md`](../../docs/reference/contracts.md).

```sh
maia help --json
maia status --json
maia agent
maia project list --json
maia provider list --json
maia workspace list --project <project-id> --json
maia workspace context show --json
maia workspace membership attach <workspace-id> <project-id> <repository-id> --expected-workspace-revision <revision> --expected-context-revision <revision> --json
maia workspace select <workspace-id> <project-id> <repository-id> --expected-workspace-revision <revision> --expected-context-revision <revision> --json
maia session create <workspace-id> --json
```

`maia help --json` reports implemented and source-candidate commands separately. JSON results are written to stdout; diagnostics and errors are written to stderr.

`maia provider list` is a source-candidate, release-disabled view of configured provider pools. It reports identifiers, model selection, availability counts, and the default pool; credential material is never included.

`maia agent` is implemented by [`@maiaos/agent-harness`](../../packages/agent-harness/README.md) with official Pi packages. It is not a runtime selector for Codex, Claude, installed Pi, or `pi-rpc`.

The target `maia session attach` client is a deliberately small renderer over
the authoritative Session timeline. It uses a replaceable Pi TUI adapter,
implements attach/detach, interrupt, status, trace, and tool inspection, and
owns no Session state. See the
[minimal Pi SDK TUI contract](../../docs/maia-agent/architecture.md#minimal-pi-sdk-tui)
and the [live observability contract](../../docs/operations.md#live-observability-contract).

The target `maia observe feed --jsonl` opens one authorized aggregate Node
stream across Agent, Swarm, Node, provider, voice, A2A, security, and storage
domains. `maia observe session <id> --follow` is its Session-focused causal
projection. Neither command connects to or backpressures a worker directly.

Consequential node mutations use exact identifiers, revisions, idempotency keys, and receipts. Large prompts and sensitive input belong on bounded stdin where the command contract provides it.

The multi-project Workspace commands are callable source candidates but remain
release-disabled. They use the SDK and authenticated local-node protocol; the
current Node fails closed with `command_not_implemented` until durable
Workspace membership and selected-context authority are implemented.

## Development

```sh
pnpm --filter @maiaos/cli build
pnpm --filter @maiaos/cli lint
pnpm --filter @maiaos/cli typecheck
pnpm --filter @maiaos/cli test
```

See the root [`README.md`](../../README.md), [`ARCHITECTURE.md`](../../ARCHITECTURE.md), and [`ROADMAP.md`](../../ROADMAP.md).
