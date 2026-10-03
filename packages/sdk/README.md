# `@maiaos/sdk`

[![npm canary](https://img.shields.io/npm/v/@maiaos/sdk/canary?label=npm%20canary)](https://www.npmjs.com/package/@maiaos/sdk)

The TypeScript SDK for Maia Node: typed, validated calls to create and start
AI coding agent Sessions (Claude Code, Codex), send turns, wait for results,
read receipts and observe events, from any Node.js tool or Maia client.

`@maiaos/sdk` is the only supported request boundary between product clients
and Maia Node. The `maia` CLI, the `maia mcp` MCP server and the Desktop and
Expo clients all use it. Use it when you build your own tool or orchestrator on
top of a local Node; it transports typed operations but never owns business
authority.

## Install

```sh
pnpm add @maiaos/sdk@canary
```

Only `canary` builds are published. They are not release-qualified and can lag
the source in this repository; npm's automatic `latest` tag also points at a
canary build. A Node must be running locally (see the
[quick start](../../README.md#quick-start)).

## Example

```ts
import { connectNodeApi } from "@maiaos/sdk/node";

const { client, status } = await connectNodeApi({ profile: "default" });
console.log(status.lifecycle); // "ready"

const projects = await client.listProjects(
  { afterCursor: "0", limit: 20 },
  { messageId: "request_projects_1" },
);
for (const project of projects.items) console.log(project.id, project.name);
```

`connectNodeApi` finds the profile's private connection descriptor, reads its
credential and proves the Node's identity with an authenticated `node.status`
before it returns the client.

## Key concepts

- **One typed client.** `LocalNodeClient` has one method per operation, for
  example `createSession`, `startSession`, `sendTurn`, `waitTurns`,
  `observeSessions`, `stopSession`, `resumeSession`, `diffSession`,
  `archiveSession`, `getReceipt`,
  `listConnections` and `showConnectionUsage`. Parameters and results are the
  `@maiaos/protocol` types, validated on both sides. Human-only methods such as
  `previewHoldPlace`, `confirmHoldPlace`, `previewHoldRelease`,
  `confirmHoldRelease` and `listHolds` check that the Node echoes the exact
  binding they sent.
- **Typed call.** `call(method, parameters, options)` serves every operation
  whose feature descriptor binds `sdk.operation: "call"` (today
  `reference.resolve` and `session.rename`; `LOCAL_NODE_CALL_METHODS` lists
  them from a static table the type checker holds to the descriptors, so a
  client does not bundle the feature registry): parameters and results are typed from the protocol unions, the
  payload is validated before sending, and the answer must name the method
  and, for a command, carry a receipt with the command ID sent. An
  unconfirmed command fails `outcome_unknown`. Such an operation has no
  method of its own.
- **Request options.** Every call takes `{ messageId, signal? }`. The
  `AbortSignal` cancels the request; a mutation cancelled after dispatch
  reports `outcome_unknown` instead of guessing.
- **Errors.** Failures are `MaiaClientError` values with a stable code
  (`transport_failure`, `cancelled`, `outcome_unknown`, `remote_error`, ...)
  and, for Node rejections, the protocol error. Reconcile an unknown outcome
  with `getReceipt` and the same command ID; never retry with a new one.
- **Errors as one value.** `classifyClientError` turns any failure into a
  `MaiaError` (`_tag: "MaiaError"`); `mutation: true` marks a request that may
  have changed Node state. Its `kind` is `cancelled`, `conflict`, `declined` (a person declined the
  native confirmation; nothing was sent), `denied`, `invalid`, `not_found`,
  `offline`, `outcome_unknown` (a mutation's answer never arrived), `refused`
  or `unavailable`, plus the Node's `code` and `retryable`. The CLI and
  clients act on `kind`, never on a code string.
- **Session tasks.** `planSessionCreation` splits text into tasks (one per
  line, or the whole text; at most 32 of at most 16 KiB each), picks the
  Workspace (a Project's ready Workspaces, its main checkout first, through
  `orderExecutionWorkspaces`; a choice for the caller, which the Node still
  validates) and mints every command ID once. `createSessions` runs each
  item, four at a time: `session.create`, `session.start`,
  `awaitSessionRunning`, then the task as the first `turn.send`. Each item
  ends `sent` (or `started` without a task), `refused` with its `MaiaError`,
  or `unknown`. Each outcome has a required `receipts` field with the Node's
  receipt of every step that committed (`create`, `start`, `send`; `{}`
  before any). When `session.create`, `session.start` or `turn.send` fails,
  refused or unknown, the error carries that step's `commandId`; only an
  `unknown` one needs reconciling with `receipt.get`. A `session.show`
  failure has none. A caller passing hand-built `previous` outcomes adds
  `receipts: {}`. Called again with `previous` outcomes, it replays only the
  unsettled items with the same command IDs and request bodies, so the Node
  answers with the original Sessions and turns and no turn is sent twice.
  The SDK composes existing operations here and owns no authority.
  `@maiaos/sdk/node/effect` has the same as `planSessionCreationEffect`,
  `createSessionsEffect` and `awaitSessionRunningEffect`.
- **Node changes.** `watchNodeChanges(relay, { instanceId, newId })` builds
  each `observe.events` subscribe message, checks every frame's size, schema
  and correlation, and yields `records` and `resync` changes; when the
  platform `StreamRelay` closes it resubscribes from the last cursor, and a
  gap or reset yields a `resync`. `reduceNodeChanges` is the pure frame
  step.
- **Session attach (S12b).** `attachSession` (`@maiaos/sdk/node`) yields one
  Session's `session.attach` frames; `attachSessionEffect`
  (`@maiaos/sdk/node/effect`) discovers the Node first. The pure
  `reduceSessionAttach` reducer in the root entry folds frames into the view
  every client renders, with `sessionAttachCursor` for a reattach.
- **Transport limits.** The Node.js adapter accepts only the exact
  `127.0.0.1` origin, bounds bodies to 1 MiB, admits eight concurrent
  requests per transport and applies a five-second deadline.

| Entry point                      | Contents                                                                                                                                                                                                                                                                                                             |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@maiaos/sdk`                    | Platform-neutral `LocalNodeClient`, request options, errors, attach reducer                                                                                                                                                                                                                                          |
| `@maiaos/sdk/node`               | `connectNodeApi`, `createNodeApiClient` and WebSocket observations (Node.js)                                                                                                                                                                                                                                         |
| `@maiaos/sdk/node/effect`        | The same discovery and client as Effect values, for Effect programs (Node.js); `connectSessionNodeApiEffect` connects as one executor Session from its launch environment; `openNodeBridge` speaks the SSH stdio bridge over a process the caller spawned, with `sshCommandArguments` and `bridgeScript` to build it |
| `@maiaos/sdk/voice-orchestrator` | Voice orchestrator prompt and tool schemas for Realtime clients                                                                                                                                                                                                                                                      |
| `@maiaos/sdk/voice-pi-relay`     | Voice-to-Pi relay contracts                                                                                                                                                                                                                                                                                          |

Browser and mobile bundles import only the root entry, so they never receive
Node.js filesystem modules or the profile credential.

## Status

Source-implemented candidate. Methods mirror the registered operations; many
are release-disabled at the Node. The SDK never starts or stops a Node, reads
Node storage or supervises processes.

### Target observation client

Planned, not exported: one aggregate, transport-neutral observation client
generated from the protocol.

```ts
client.observations.snapshot(query, options);
client.observations.subscribe(query, { after, signal });
client.observations.session({ agentSessionId, includeContent }, options);
client.observations.pipeline({ processorId, partitionId }, options);
```

`subscribe` opens one authorized feed for any number of Projects and Sessions
with a signed, resumable cursor; slow consumers get typed gap and reset
results rather than backpressuring workers. A generated, reflective operation
catalog (`client.operations.list`, `show`, `invoke`) is also planned.

## How it fits in Maia

```text
product client ──► @maiaos/sdk ── authenticated loopback HTTP ──► Maia Node
                        │
                        └── types and schemas from @maiaos/protocol
```

See [`ARCHITECTURE.md`](../../ARCHITECTURE.md) and the
[Node README](../../services/node/README.md).

## Development

```sh
pnpm --filter @maiaos/sdk build
pnpm --filter @maiaos/sdk lint
pnpm --filter @maiaos/sdk typecheck
pnpm --filter @maiaos/sdk test
```

## Documentation

- [Normative contracts](../../docs/reference/contracts.md)
- [CLI reference](../../docs/reference/cli.md) for the JSON projections of the
  same operations
- [`@maiaos/protocol`](../protocol/README.md)

## License

No license has been published yet. All rights reserved.
