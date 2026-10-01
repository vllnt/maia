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

`maia session create --executor <codex-cli|claude-code>` lets the Node bind the
account with the most usage left, and `--connection <connection-id>` pins one.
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

## External questions and recorded answers (source candidate)

```sh
maia interaction create --input-stdin --json
maia interaction list <project-id> <session-id> --status pending --limit 8 --json
maia interaction show <interaction-id> --json
maia interaction respond --input-stdin --json
maia interaction cancel --input-stdin --json
```

Mutations take the exact public SDK parameter object as JSON on stdin, bounded to
128 KiB and 32 chunks. Creation includes a caller-chosen stable `commandId`, exact
existing `projectId`/`sessionId`, `expectedSessionRevision`,
`origin: { "kind": "external-cli" }`, `kind`, `subject` and `body`. A selection
also supplies 2–8 frozen `{ "optionId", "label" }` choices; a question uses a
text answer. Optional `expiresAt` must be later than Node time. Creation requires
an idle Session and never creates, starts or wakes one.

Respond takes `commandId`, `interactionId`, `expectedRevision` and either
`answer: { "kind": "text", "value": "..." }` or
`answer: { "kind": "selection", "optionIds": ["yes"] }`. Cancel takes the same
identity/revision fields without `answer`. There is no `--yes`, permission grant,
confirmation proof or hidden action. Answers record data, never approval to act.
Origin is a request label, not identity proof; Node rejects Invocation attachments.

Lists require both exact IDs, accept `--status pending|answered|cancelled|expired`,
`--limit 1..100` and `--after <cursor>`, and stop at the 64 KiB result budget even
before the row limit. No global selector exists. On a stale cursor, restart the
same scoped read without a cursor. List/create/cancel and receipts omit answers;
authorized show/respond include them. Human output keeps literal text JSON-escaped.

Reuse the same input and command ID after an uncertain result. The error includes
`recovery.commandId`; use `maia receipt show <command-id>` and `interaction show`
to reconcile. Do not invent a new command ID or treat a malformed response as
proof that nothing was recorded. Reads and retries never trigger another action.
The current Node limits are eight effective-pending and 128 retained records per
Session, 512 retained per profile. Expiry is projected on reads without writes;
full retention fails closed without deleting history.

These are source candidates, not Desktop or release qualification. Native cards,
real authenticated built-Node dogfood and independent acceptance are tracked
separately.

## Confirmed Project metadata (source candidate)

```sh
maia project create-preview --input-stdin --json
maia project create-confirm --input-stdin --json
maia project rename-preview --input-stdin --json
maia project rename-confirm --input-stdin --json
```

Create preview takes strict JSON `commandId`, `containerId`,
`expectedContainerRevision`, and `name`. Rename preview takes `commandId`,
`containerId`, `projectId`, `expectedRevision`, and `name`. Revisions are exact
positive decimal strings. Confirmation repeats the normalized preview inputs
plus `inputDigest` and `proof`; do not send the whole preview response or add a
Project ID to create input. Stdin is bounded to 8 KiB and 32 chunks.

Review the exact scope and name before explicitly invoking confirmation.
JSON previews include a sensitive proof; human text omits it. Confirmations
return the Project, receipt, and delivery status without proof. There is no
`--yes` or automatic confirmation. Retry the same confirmation and command ID;
an ambiguous result carries that ID for `maia receipt show` reconciliation.
Errors omit server diagnostics and proof material.

Creation adds only Project metadata to an existing container. It creates no
repository, directory, execution Workspace, Session, or active selection.
Rename changes only the Project label and revision. Existing `project add`,
list/show, Workspace, and Session commands retain their contracts. These are
release-disabled candidates, not repository-free Session readiness.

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

Future Session attach and observation commands are specified in the
[CLI reference](../../docs/reference/cli.md); they are not implemented here.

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

```sh
maia presentation catalog --json
maia presentation directory --input-stdin --json
maia presentation projects --input-stdin --json
maia presentation sessions --input-stdin --json
```

The catalog returns exact component profiles, version and digest. Directory
reads Workspace containers; Projects reads one container's Projects. Both take
strict JSON with `catalogVersion`, `catalogDigest`, `viewId`, `generation`
(0–2,147,483,647) and `page` (`limit` 1–100, optional `afterCursor`);
Project pages also name `page.containerId`. JSON separates validated specs
from bounded resources. Project results keep the input membership cursor apart
from the next-page cursor, parent/Project revisions and Node-authored graph.

Sessions uses the same catalog/view binding plus exact `target` container/Project
IDs, revisions and optional used `membershipCursor`. Its `page` repeats
`projectId` and requires numeric `afterCursor` (`"0"` initially) and `limit`.
Node checks membership before and after listing; membership and Session cursors
are not interchangeable.

These public SDK reads require the authenticated operator connection and
8 KiB/32-chunk stdin. Node rejects Invocation attachments; views/generations
correlate requests, not authority. Unknown catalog versions and caller authority
fields fail closed. Reads grant no user/device identity, execution focus or
mutation permission. Built disposable checks cover empty/populated pages,
catalog mismatch, credential rejection and cleanup; renderer, multi-client and
release qualification remain separate.

## Sign-in (source candidate)

```sh
maia login
maia login codex [--name codex-2] [--device-code]
maia login claude
maia login vercel-ai-gateway
printf '%s' "$KEY" | maia --json login vercel-ai-gateway --api-key-stdin
maia connection usage codex-1 [--refresh]
```

`maia login` is the one sign-in. At a terminal it lists the Node's worker
accounts and the Maia agent's model providers, then offers a keyboard menu.
`login codex` and `login claude` add a worker account: Maia proposes the next
free name, creates the account, runs the vendor's own sign-in for its private
root and shows its usage; an existing name signs that account in again. Maia
never reads or stores the vendor credential. Any other target is a model
provider from Pi's catalog: Pi's own subscription or API-key sign-in stores one
credential per provider in Maia's `auth.json`. Agents and scripts use `--json`:
`login codex --name <name>` then returns a device code to relay, and
`--api-key-stdin` takes a key a person supplied. On a server or over SSH there is no browser to open: Codex then
signs in with a device code and Claude Code with a link plus a code you paste
back, both from any other device. `list` and `usage` show each account's plan, 5-hour and weekly
windows and reset credits. Connection commands accept an account name wherever
they take a connection id. See [`docs/reference/cli.md`](../../docs/reference/cli.md).

## Coordinator MCP server (source candidate)

```sh
maia mcp
maia --profile <name> mcp
```

`maia mcp` serves the protocol's coordinator tool registry over stdio as an
MCP server (protocol 2025-06-18), for Claude Code or Codex acting as the swarm
brain. The twenty tools (`node_status`, `project_list`, `workspace_list`,
`connection_list`, `session_create`, `session_start`, `session_show`,
`turn_send`, `turn_wait`, `turn_show`, `session_observe`,
`session_events_list`, `turn_interrupt`, `session_stop`, `session_resume`,
`receipt_get` and the remaining reads) take the wire parameters as JSON
arguments; their input schemas are generated from the protocol, so they never
drift from `maia --json` commands. Each call reaches the Node through the same
SDK path as the CLI, with the operator's local credential and the chosen
profile. A result is the Node's JSON; a failure is an `isError` result carrying
the protocol error and, for an unknown outcome, the command id to reconcile
with `receipt_get`.

Standard output carries the protocol alone; logs go to standard error. The
server stops when the client closes standard input and exits 0. Cancelling a
tool call does not recall a request already sent to the Node: a mutation may
still apply, so reconcile it with `receipt_get` and the same command id. No human-only
operation (accounts, integrations, executable approval, confirmations,
interaction answers) is exposed. The `maia` Claude Code plugin registers this
server in its `.mcp.json`; the `maia-orchestration` Skill describes the tools.

## Development

```sh
pnpm --filter @maiaos/cli build
pnpm --filter @maiaos/cli lint
pnpm --filter @maiaos/cli typecheck
pnpm --filter @maiaos/cli test
pnpm dev:cli
maia login
```

`pnpm dev:cli` puts `maia` on `PATH` via `~/.local/bin/maia` and rebuilds when CLI, Agent, SDK, or protocol source is newer than the artifact.

Each call runs the checkout it belongs to: `MAIA_DEV_ROOT` when set, else the
innermost Maia OS checkout around the working directory (so a worktree runs its
own build), else the checkout that last ran `pnpm dev:cli`. Another checkout is
built and run by its own `scripts/dev/maia.mjs`. Claude Code starts the plugin's
`maia mcp` in its project directory, so the MCP server matches the checkout
being worked on; outside any checkout it uses the installed one.

See the root [`README.md`](../../README.md), [`ARCHITECTURE.md`](../../ARCHITECTURE.md), and [`ROADMAP.md`](../../ROADMAP.md).
