# @maiaos/sdk

The TypeScript SDK for Maia Node: typed, validated calls to create and drive
AI coding agent Sessions, send turns, wait for results, read receipts and
observe events.

> **Pre-release.** Maia publishes `canary` builds to npm only, and `latest` follows the newest
> one (earlier nightly builds are historical). They are not release-qualified,
> and Maia has no stable release
> ([D-202](https://maia-os.vllnt.com/en/docs/decisions#d-202)).

## Requirements

- Node.js 24.24.0.
- A running Maia Node on the same machine. See the
  [quick start](https://github.com/vllnt/maia#quick-start).

## Install

```sh
pnpm add --config.minimum-release-age-exclude='@maiaos/*' @maiaos/sdk@canary
```

## Usage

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
credential and proves the Node's identity before it returns the client. A
mutation takes a revision and a command ID you choose; after an unknown outcome,
retry with the same command ID and read the receipt with `client.getReceipt`.

Without `runtimeRootOverride`, discovery reads `runtime.root` from the
profile's `config.toml` (`default` when you name no profile) and uses the
platform folders when the file sets none. A file it cannot read or decode
fails discovery before any Node is contacted. The Node-only
`@maiaos/sdk/config` entry exports that reader, `readProfileConfig`, with the
file's schema and parser.

In an Effect program, `@maiaos/sdk/node/effect` returns the same client with
Effect values. Its message IDs come from the `SecureRandom` service, so provide
a layer; an SDK failure is a `MaiaClientError` that `Effect.catchTag` matches:

```ts
import { connectNodeApiEffect } from "@maiaos/sdk/node/effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

const projects = Effect.gen(function* () {
  const { client } = yield* connectNodeApiEffect({ profile: "default" });
  return yield* client.listProjects(
    { afterCursor: "0", limit: 20 },
    { messageId: "request_projects_1" },
  );
}).pipe(
  Effect.catchTag("MaiaClientError", (error) => Effect.die(error.message)),
  Effect.provide(SecureRandom.layerWebCrypto),
);
```

Every call takes request options: a `messageId`, an optional `signal` to cancel
and an optional `deadlineAt`, a `bigint` on your own `Clock.monotonicTimeNanos`
for an in-process requester that bounds its waiting. The SDK's own requesters
ignore `deadlineAt`.

## Browser

`@maiaos/sdk/browser` is the transport of a page that a Node serves at
`/panel/`: it posts each request to the Node's panel operation path with the
browser's own cookie and the session value in the Node's panel header, and
tells the page when the Node ends the session. `@maiaos/sdk/browser/effect`
holds the page's Effect programs: the `#code=` sign-in, the pasted link or
code, and the sign-out. It also exports the Effect client
(`createLocalNodeEffectClient`), browser-safe: a test fails if the entry
reaches a Node built-in.

For live updates instead of polling, `createBrowserNodeChangeSource` returns a
`NodeChangeSource`: `watchNodeChanges(instanceId)` streams the Node's change
signals (`observe.events`) and `watchSession(sessionId, after?)` one Session's
transcript items (`session.attach`). Each subscription asks for its own
one-use ticket, opens the panel's observation socket, checks every frame
against the registry's schema and, after a dropped socket or the Node's
`resync`, tickets again and resumes after the last record it handed on; a
`resync` item tells the page to rebuild from the records that follow. One of
the item kinds is `html`: a version of an HTML page the agent wrote, as the
file's path in the Session's working directory with its size and SHA-256
digest, and the page's text when it fits the item (32,768 bytes). A rewrite
arrives as a new item with a new digest, which is what a preview reloads on.
The text is untrusted: render it only in a sandboxed frame. Every reader of
`session.attach` in this package (the change source, `attachSession` and the
SSH bridge) skips an item of a kind it does not know, so a Node with a newer
vocabulary keeps its stream open: the records that start or complete such an
item and an open item of that kind are left out, a batch that held nothing
else reads as a heartbeat, and each skip counts in the Effect metric
`maia_sdk_session_stream_skipped_items`. An SDK from before this rule ends
`session.attach` with `invalid_response` once a Session holds an `html` item;
updating the client is the recovery. Another
platform implements the same interface over its own relay with
`makeNodeChangeSource`. The Node's panel integration test
(`services/node/src/runtime/node-api/panel/session.integration.test.ts`)
proves it against the built Node and measures its latency. The local web
panel,
[`@maiaos/panel`](https://github.com/vllnt/maia/blob/main/apps/panel/README.md),
is its first host.

## Native shell

`@maiaos/sdk/shell` is the transport, stream relay and boot calls of a page
that a native shell hosts and hands an `invoke` function to. The page never
holds a credential: the shell adds it.

- `createShellTransport(invoke, { newId, target? })` sends each request to
  the shell's `node_request` command and an abort to `node_cancel`. It
  refuses a request over 512 KiB or already cancelled before any native
  call, and turns the shell's typed refusals into `MaiaClientError` codes.
  Each request carries its operation's deadline: a read the one the SDK
  gives that operation (5 seconds, 15 for a history read), a write 30
  seconds, the longest the shells allow.
- `createShellStreamRelay(invoke, openChannel)` is the Node's change relay
  (`observe.events`) over `observation_subscribe` and `observation_cancel`;
  `openChannel` opens the channel the shell sends frames on. A subscription
  the shell refuses rejects with the `MaiaClientError` the transport gives
  that reason, and no cancel follows: a refused duplicate must not end the
  subscription that holds its ID. A subscription that fails with no declared
  reason is cancelled once under the same ID. A cancel ends within 1 second,
  whatever the shell answers.
- `@maiaos/sdk/shell/effect` exports `createShellNodeChangeSource(invoke,
openChannel, nextId)`, the same `NodeChangeSource` as the browser's, with
  one Session's items over `session_attach` and `session_detach`.
- `readShellNodeLifecycle(invoke)` and `startShellNode(invoke)` read and
  start the Node on the shell's machine over `node_lifecycle_status` and
  `node_lifecycle_start`. Both answer a `ShellNodeLifecycle`: `detecting`,
  `starting` (with `profile`), `ready` (with `instanceId`, `owner`, `pid`
  and `profile`), `unavailable` or `failed` (with `reason`, and with
  `profile` when the shell reported one of 1 to 128 characters; any other
  `profile` is dropped and the record keeps its state and reason). An answer
  that is not a whole record reads as `unavailable` with the reason
  `invalid_response` and no `profile`, never as `ready`. The shell sends no
  event: the page calls the read again, and owns the pause and the deadline.
  A shell that reaches its Node by pairing (the phone) and holds no
  credential answers `unavailable` with the reason `not_paired`.
- `reportShellReady(invoke)` tells the shell that the page mounted, over
  `shell_ready`. It resolves on the shell's `null` answer and rejects any
  other.
- `readShellCapabilities(invoke)` reads which Node service steps the shell
  can offer now, over `shell_capabilities`. It answers a `ShellCapabilities`:
  `nodeService` (the shell ran the Node's own service check and got a whole
  answer), `nodeServiceInstalled` (that answer) and `pairing` (the shell
  pairs by code and keeps the credential itself; absent reads false). The
  record's version is `maia.shell/capabilities/v1`. False means "not known
  to be available now", not "no service": the shell answers false whenever
  it could not finish its check, also while another read runs. Any answer
  that is not the whole version 1 record reads every capability false, and
  so does one that says installed without a service the shell could check.
  The SDK asks once, with no retry and no cache: read it at boot and after a
  service step, never in a loop. A shell without the command rejects, which
  a caller treats like every capability false.
  The record also says `folderPicker`: true when the shell offers its folder
  chooser, and `secretEntry`: true when a person may type a secret's value
  for the shell's own Node (D-356); an older shell sends neither field,
  which reads false.
- `pickShellFolder(invoke)` shows the shell's folder chooser, over
  `folder_pick`, and answers the absolute path the person chose, or
  `undefined` when they cancelled. The page sets it no deadline: the shell
  closes its chooser after its own bound. One chooser opens at a time (a
  second call rejects with `saturated`); a shell without the command, or
  one that denied the page, rejects with `invalid_request`, and an answer
  that is not a whole record with `invalid_response`.
- `pairShellNode(invoke, pairing)` pairs a shell with a Node by the one-time
  code `maia node pair` printed, over `shell_pair`. The SDK checks the origin
  (loopback or a private IPv4 reach origin) and the code's form before the
  shell sees them, builds the `node.pairing.redeem` request, and checks the
  answer; the shell sends it with the code, keeps the credential the Node
  returns, and answers without it. The SDK drops a credential a shell passes
  on anyway. A shell that does not answer within 31 seconds (the 30-second
  deadline of a write plus its 1-second cancellation deadline) rejects with
  `outcome_unknown`.
- `unpairShellNode(invoke)` asks a shell that reports `pairing` to forget
  its pairing, over `shell_unpair`: the shell deletes the credential it
  keeps and answers `null`, and its next lifecycle read is `not_paired`.
  The Node keeps the pairing until a person revokes it. Any other answer
  rejects with `invalid_response`, a shell without the command with
  `invalid_request`, and no answer within 6 seconds with `outcome_unknown`.
- `readShellUpdateStatus(invoke)` reads what the shell knows about updates,
  over `shell_update_status`: `bundleVersion`, and `pendingBundle`,
  `nativeUpdate` and `fallback`, each `null` when the shell reported none.
- `reportShellPageBusy(invoke, busy)` tells the shell whether the page is
  busy, over `page_busy_set`, once per call with no debounce.
- `applyShellUpdate(invoke, when)` asks the shell to apply its ready native
  update, over `shell_update_apply`, `now` or once the page is `idle`, and
  answers the outcome: `restarting`, `waiting_for_idle`, `busy` or
  `nothing_ready`.

The three update functions ask the shell once, with no retry and no cache, and
reject with a `MaiaClientError`: `invalid_response` for an answer that is not
a whole record (or, for the busy report, not `null`, and for the apply, no
known outcome), `invalid_request` when
the shell does not offer the command or denied the page, and
`transport_failure` otherwise, also when the host has not answered after 6
seconds.

The three boot functions and the capabilities read reject with a
`MaiaClientError`, mapped as the transport maps a refusal. The lifecycle
read, the ready report and the capabilities read also reject as a
`transport_failure` when the host has not answered after 6 seconds (the
bridge's 5-second deadline plus its 1-second cancellation deadline). The
start has no page-side deadline: the shell answers it only once its Node is
ready or failed, under a bound of its own.

The host generates every ID, and the shell admits one prefix per command
pair: `renderer_` for a request, `observation_` for a change subscription
and `attach_` for a Session's items, each followed by letters and digits.
The entry imports no webview framework; a test fails if it reaches a Node
built-in or any package but `effect`.

## Status

**Source candidate.** This is the only request boundary between product
clients and Maia Node: the `maia` CLI, the MCP server and the Desktop and
Expo clients use it. It transports typed operations and never owns business
authority. Many methods mirror operations that are release-disabled at the
Node.

## Links

- [SDK reference](https://maia-os.vllnt.com/en/docs/reference/sdk)
- [Normative contracts](https://maia-os.vllnt.com/en/docs/reference/contracts)
- [`@maiaos/protocol`](https://github.com/vllnt/maia/blob/main/packages/protocol/README.md)
- [Security policy](https://github.com/vllnt/maia/blob/main/.github/SECURITY.md)
- [Repository](https://github.com/vllnt/maia)
