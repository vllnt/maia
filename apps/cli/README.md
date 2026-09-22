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
maia --profile development status --json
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

`maia session create` also accepts the all-or-none pinned selection
`--agent-definition <key> --agent-definition-version <version> --agent-definition-digest <sha256>`.
Version is an exact string token, not a number; digest is `sha256:` followed by
64 lowercase hexadecimal characters. Partial or malformed selections fail before
transport. The request carries `definitionRef`; creation output preserves the
Node-returned `agentDefinitionRef` when present, as do Session reads. This is
bound metadata only: it grants no activation, tools, or provider authority.
Ordinary Node composition includes the shipped Maia definition catalog and rejects
unknown bound references. Binding requires explicit selection; the CLI does not
automatically provision or bind Sessions. Omitting all three flags preserves
unbound creation; bound activation remains denied.

The release-disabled `maia session agent-permission preview --input-stdin` and
`confirm --input-stdin` commands accept strict JSON bounded to 8 KiB and 32 chunks.
Preview input contains exact `sessionId`, `workspaceId`,
`expectedSessionRevision`, `expectedWorkspaceRevision`, `definitionRef`,
`operationIds`, and stable `commandId`. Confirmation adds the Node-issued
`inputDigest` and `proof` to that same binding, not the entire preview response.
JSON preview output includes the proof for trusted human review; text output
omits it. Confirmation output contains the grant and receipt, never the proof.
There is no `--yes`, automatic confirmation, or model authorization path. These
human-only grant candidates do not enable bound workers or dispatch.

## Workspace container commands (source candidate)

`container` names the user-facing Workspace container; the existing `workspace`
commands still address execution contexts. Project registration (`project add`)
and Session creation (`session create <workspace-id>`) keep their existing inputs.

```sh
maia container list --limit 20 --json
maia container show <container-id> --limit 20 --json
maia container create-preview --input-stdin --json
maia container create-confirm --input-stdin --json
maia container rename-preview --input-stdin --json
maia container rename-confirm --input-stdin --json
```

Reads accept `--after <cursor>` and `--limit <1..100>`; cursors are opaque and
bound by Node to the actor, operation and exact scope. Create preview takes
strict JSON `{ "commandId": "command_example", "name": "Personal" }` on stdin.
Rename preview additionally requires `containerId` and `expectedRevision`.
Confirmation takes the same input plus the reviewed preview's `inputDigest`
and `proof`, not the entire preview response. Input is bounded to 8 KiB and
32 chunks. JSON preview output intentionally includes the confirmation
capability; protect it and do not put it in logs. Human text omits the proof.
Confirmation returns the container, receipt and delivery status, never proof.

There is no `--yes`, automatic preview-to-confirm chain, or hidden mutation.
Node owns proof expiry, actor binding, revisions, idempotency and receipts.
Reuse the exact confirmation and command ID for retries; an ambiguous outcome
includes that command ID for `maia receipt show <command-id>` reconciliation.
Errors use bounded stable codes without server diagnostic text. These commands
remain release-disabled candidates; built-artifact qualification is incomplete.

`maia help --json` reports implemented and source-candidate commands separately. JSON results are written to stdout; diagnostics and errors are written to stderr.

Product commands discover the owner-private Node API descriptor and use the
SDK's authenticated `127.0.0.1` HTTP transport. A built-artifact integration
test qualifies status against the ordinary built Node for both the default
and an explicitly selected non-default profile, including descriptor identity,
wrong-profile and credential rejection, and SDK-owned shutdown. Node-backed product commands
may select an existing local Node runtime with the leading global form
`maia --profile <name> <command>`. This runtime selector is not a configuration
profile or Session/execution profile. It is validated before discovery and is
bound only to that invocation; omitting it retains the `default` runtime.
Command-owned `--profile` options after the command keep their existing meaning.
Standalone `maia agent` continues to operate without a running Node and receives
all of its arguments unchanged; prefixing Agent with the Node selector is
rejected. The CLI never receives the WebSocket observation credential in
renderer code.

`maia provider list` is a source-candidate, release-disabled view of configured provider pools. It reports identifiers, model selection, availability counts, and the default pool; credential material is never included.

`maia agent` is Pi rebranded for Maia and is implemented by [`@maiaos/agent`](../../packages/agent/README.md) with official Pi packages. It keeps Pi's extension API for tools, slash commands, CLI flags, shortcuts, renderers, providers, and lifecycle hooks; there is no Maia-specific plugin API. It does not invoke or require an installed `pi` executable and never reads `~/.pi`. `-ne` and `--no-extensions` keep Pi's narrow meaning: skip discovered executable extensions while allowing explicit `-e`/`--extension` paths; reviewed Maia kernel capabilities, Skills, and `AGENTS.md` remain available.

`maia recovery` is a small model-free installation check. The executable routes it before enforcing the normal exact-Node gate or dispatching the product CLI and reports whether its bootstrap is executing and whether the exact Node runtime, product CLI payload, and Agent payload are available. It never reads Project configuration, starts Maia Node, loads an Agent extension, or calls a model. A failed check recommends reinstalling the same or newer signed Maia release; it does not mutate the installation.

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

The internal first-owner bootstrap confirmation policy validates the complete
preview against the original intent and requires exact `YES <preview-id>` input
through an injected, scoped trusted-terminal service within the preview deadline.
It is not a command: no native controlling-terminal adapter, FD 3 writer, launcher,
or apply integration is implemented. A future adapter must refuse non-TTY stdin
but read approval only from its separately owned controlling terminal, never stdin.

## Authored presentation reads (source candidate)

`maia presentation catalog --json` returns the exact operator-local component
catalog. `maia presentation directory --input-stdin --json` reads Workspace
containers; `maia presentation projects --input-stdin --json` reads one exact
Workspace's Projects. Both accept strict JSON with the current `catalogVersion`,
`catalogDigest`, `viewId`, `generation` and `page`. Project pages additionally
require `page.containerId`; both pages accept `limit` (1–100) and optional
`afterCursor`. The Project result preserves the input membership cursor separately
from the next-page cursor, parent/Project revisions and the Node-authored graph.
These are bounded public SDK reads, not execution-focus changes or mutation
permissions. Unknown catalog versions and caller authority fields fail closed.

## Development

```sh
pnpm --filter @maiaos/cli build
pnpm --filter @maiaos/cli lint
pnpm --filter @maiaos/cli typecheck
pnpm --filter @maiaos/cli test
pnpm dev:cli
maia login vercel-ai-gateway --api-key-stdin
```

`pnpm dev:cli` puts `maia` on `PATH` via `~/.local/bin/maia` and rebuilds when CLI, Agent, SDK, or protocol source is newer than the artifact.

See the root [`README.md`](../../README.md), [`ARCHITECTURE.md`](../../ARCHITECTURE.md), and [`ROADMAP.md`](../../ROADMAP.md).
