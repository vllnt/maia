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
maia agent -ne                  # Skip project executable extensions
maia recovery                  # Model-free installation check
maia project list --json
maia provider list --json
maia workspace list --project <project-id> --json
maia workspace context show --json
maia workspace membership attach <workspace-id> <project-id> <repository-id> --expected-workspace-revision <revision> --expected-context-revision <revision> --json
maia workspace select <workspace-id> <project-id> <repository-id> --expected-active-workspace-id <workspace-id> --expected-active-context-revision <revision> --expected-workspace-revision <revision> --expected-context-revision <revision> --json
maia session create <workspace-id> --json
```

`maia help --json` reports implemented and source-candidate commands separately. JSON results are written to stdout; diagnostics and errors are written to stderr.

`maia provider list` is a source-candidate, release-disabled view of configured provider pools. It reports identifiers, model selection, availability counts, and the default pool; credential material is never included.

`maia agent` is Pi rebranded for Maia and is implemented by [`@maiaos/agent-harness`](../../packages/agent-harness/README.md) with official Pi packages. It keeps Pi's extension API for tools, slash commands, CLI flags, shortcuts, renderers, providers, and lifecycle hooks; there is no Maia-specific plugin API. It does not invoke or require an installed `pi` executable and never reads `~/.pi`. `-ne` and `--no-extensions` keep Pi's narrow meaning: skip discovered executable extensions while allowing explicit `-e`/`--extension` paths; reviewed Maia kernel capabilities, Skills, and `AGENTS.md` remain available.

`maia recovery` is a small model-free installation check. The executable routes it before enforcing the normal exact-Node gate or dispatching the product CLI and reports whether its bootstrap is executing and whether the exact Node runtime, product CLI payload, and Agent harness payload are available. It never reads Project configuration, starts Maia Node, loads an Agent extension, or calls a model. A failed check recommends reinstalling the same or newer signed Maia release; it does not mutate the installation.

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
release-disabled. They use the SDK and authenticated local-node protocol backed
by durable server-owned membership and active-context state. Orchestrator
switching and release qualification remain later slices.

## Development

```sh
pnpm --filter @maiaos/cli build
pnpm --filter @maiaos/cli lint
pnpm --filter @maiaos/cli typecheck
pnpm --filter @maiaos/cli test
```

See the root [`README.md`](../../README.md), [`ARCHITECTURE.md`](../../ARCHITECTURE.md), and [`ROADMAP.md`](../../ROADMAP.md).
