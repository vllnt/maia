# `@maiaos/protocol`

[![npm canary](https://img.shields.io/npm/v/@maiaos/protocol/canary?label=npm%20canary)](https://www.npmjs.com/package/@maiaos/protocol)

The operation registry and Effect Schema contracts that Maia Node and every
Maia OS client agree on: operation IDs, request and response envelopes, errors,
receipts, and the MCP tool definitions that AI coding agents such as Claude
Code and Codex call.

`@maiaos/protocol` is the single source of truth for Maia's wire contracts. The
Node validates every request against it, and `@maiaos/sdk`, the `maia` CLI, the
`maia mcp` MCP server and the Desktop client are generated from it or checked
against it. Use it to validate Maia payloads or to build tooling over the
registry. To talk to a running Node, use [`@maiaos/sdk`](../sdk/README.md).

## Install

```sh
pnpm add @maiaos/protocol@canary
```

Only `canary` builds are published. They are not release-qualified and can lag
the source in this repository. npm also points the automatic `latest` tag at a
canary build; no stable version exists.

## Example

```ts
import {
  MAIA_PROTOCOL_VERSION,
  projectListParametersSchema,
} from "@maiaos/protocol";

const parsed = projectListParametersSchema.safeParse({
  afterCursor: "0",
  limit: 20,
});
if (parsed.success) console.log(MAIA_PROTOCOL_VERSION, parsed.data.limit);
// maia.protocol/v1alpha1 20
```

## Key concepts

- **Operations.** Each Node operation has a stable ID (`session.create`,
  `turn.wait`, `receipt.get`), strict parameter and result schemas, an
  exposure class for Agent requests (`eligible`, `human-only` or
  `unsupported`) and receipt rules. New operations must be classified to
  compile.
- **Runtime schemas.** Every schema exposes `parse` and `safeParse`
  (`RuntimeSchema<T>`), and its TypeScript type is inferred from the same
  schema. Effect Schema is the implementation; Effect types do not leak into
  the public API.
- **Envelopes, errors and receipts.** Envelopes carry the
  `maia.protocol/v1alpha1` identifier. Errors have a stable `code` and a
  `retryable` flag; a `saturated` error may add `saturation`: `admission`
  (the Node's request slots, free within moments) or `account` (an account's
  Session slots or vendor limit). Errors decode strictly like every wire
  schema: a client that reads an error with a key it does not know (a peer
  of another version) rejects the answer as invalid, and a bridge failure
  frame then keeps only the bridge's own code. A mutation's receipt binds
  actor, command ID, method, target and revision, so a retry with the same
  command ID replays the first result.
- **Node API transport.** Unary operations use `POST /api/v1/operations` on
  `http://127.0.0.1:<port>`; observations use the `/api/v1/observations`
  WebSocket with the `maia.node.observations.v1` subprotocol, which carries
  `observe.events` and `session.attach`. The discovery descriptor admits only
  that loopback origin.
- **Session item stream (S12b).** `SessionStreamRecord`, `SessionItem` and
  the `session.attach` subscribe and frame schemas
  (`SESSION_STREAM_SCHEMA_VERSION`, `maia.session-stream/v1`) are additions to
  `v1alpha1`. A record carries its Session, turn, owner `sequence` and Node
  `epoch`; `item.delta` is live-only.
- **SSH stdio bridge.** `maia.node.stdio/v1` carries the same request and
  response envelopes, one JSON object per line, over `ssh` to a remote Node's
  `maia-node bridge`, after a `ready` frame holding that Node's status
  (`bridgeServerFrameSchema`, `bridgeRequestFrameSchema`); the remote Node
  registry is `node.remote.*`.
- **Emergency holds.** The human-only `hold.place.preview`/`confirm`,
  `hold.release.preview`/`confirm` and `hold.list` operations name 1–64 exact
  Project or account targets (no wildcard). Work refused by a hold fails with
  the error code `held` (`HOLD_ADMISSION_ERROR_CODE`), and `session.stopped`
  may carry the `holdId` that stopped the Session. Both are additions to
  `v1alpha1`: a reader built before them rejects a `session.stopped` event
  that names a hold.
- **Session roles and guards.** `SESSION_ROLE_OPERATIONS` lists what a
  `worker` and an `orchestrator` Session reach with its own credential
  (`Authorization: Maia-Session`, scheme `NODE_API_SESSION_CREDENTIAL_SCHEME`);
  both roles admit `session.list`, scoped by the Node to the credential's
  Project before pagination, and anything else outside the role fails
  `role_denied`. This adds no request or response fields; older Nodes refuse
  that Session-authenticated read. `project.guard.show` and the human-only
  `project.guard.preview` and `project.guard.confirm` read and replace a
  Project's four fan-out limits, each
  of which trips with its own code in `SESSION_GUARD_ERROR_CODES`.
- **References and titles.** `reference.resolve` turns an ID, an ID prefix
  (`MIN_REFERENCE_PREFIX_LENGTH` hexadecimal digits), a name or a Session title
  into one exact ID or up to `MAX_REFERENCE_CANDIDATES` candidates, or, without
  a reference, the Project or Workspace whose registered folder contains a
  path. `Session.title` (at most `MAX_SESSION_TITLE_LENGTH` characters, one
  line) is an optional field, `session.create` takes one, and
  `session.rename` with its `session.renamed` event changes it. All are
  additions to `v1alpha1`: a reader built before them rejects a titled Session.
- **Coordinator tools.** `coordinatorToolDefinitions()` returns the 42 MCP
  tools that `maia mcp` serves (`session_create`, `turn_send`, `turn_wait`,
  ...), with input schemas generated from the operation schemas.

| Entry point                                     | Contents                                                        |
| ----------------------------------------------- | --------------------------------------------------------------- |
| `@maiaos/protocol`                              | Operation registry, envelopes, errors, receipts, domain schemas |
| `@maiaos/protocol/agent-definition`             | Agent definition schema, canonical digest encoding, eligibility |
| `@maiaos/protocol/node-profile`                 | Node.js-only profile validation and host paths                  |
| `@maiaos/protocol/feature-registry`             | Static registry binding features to SDK, CLI and Node handlers  |
| `@maiaos/protocol/voice-orchestrator`           | Voice orchestrator prompt and tool contracts                    |
| `@maiaos/protocol/voice-pi-relay`               | Voice-to-Pi relay preview, relay and reconcile contracts        |
| `@maiaos/protocol/execution-candidate`          | Execution, worktree and checkpoint candidate contracts          |
| `@maiaos/protocol/invocation-context-candidate` | Invocation context candidate contracts                          |

## Status

Source-implemented candidate. A registered operation is not a product claim:
many are release-disabled, and `maia help --json` reports which commands are
implemented and which are source candidates. A generated public operation
catalog and device-capability schemas are planned, not exported.

## How it fits in Maia

```text
@maiaos/protocol ──► @maiaos/sdk ──► maia CLI, maia mcp, Desktop, Expo client
        │
        └──────────► Maia Node (validates, authorizes, stores, writes receipts)
```

The protocol grants nothing by itself: a schema checks shape, and Maia Node
enforces authentication, revisions, confirmation and receipts. See
[`ARCHITECTURE.md`](../../ARCHITECTURE.md).

## Development

```sh
pnpm --filter @maiaos/protocol build
pnpm --filter @maiaos/protocol lint
pnpm --filter @maiaos/protocol typecheck
pnpm --filter @maiaos/protocol test
```

Source is organized in concept folders (`envelope/`, `session/`,
`coordinator-tool/`, ...), each with an export-only `index.ts` and colocated
tests, per the [source organization contract](../../docs/source-organization.md).
A scope that shares Effect Schema values with other scopes adds one private
`effect-schema.ts` entry; no `index.ts` exports Effect
([D-062](../../docs/decisions.md#d-062)).

## Documentation

- [Normative contracts](../../docs/reference/contracts.md): IDs, versioning,
  operations, events and receipts
- Module contracts: [coordinator tools](./src/coordinator-tool/README.md),
  [connections](./src/connection/README.md),
  [interactions](./src/interaction/README.md),
  [presentation](./src/presentation/README.md) and
  [harnesses](./src/harness/README.md)
- [CLI reference](../../docs/reference/cli.md)

## License

No license has been published yet. All rights reserved.
