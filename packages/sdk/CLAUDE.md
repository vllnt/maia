# `@maiaos/sdk` rules

Follow the root [AGENTS.md](../../AGENTS.md) and these narrower rules. Read the
[SDK reference](https://maia-os.vllnt.com/en/docs/reference/sdk) before changing a public entry
point.

- The root export stays platform- and transport-neutral. Node filesystem,
  process, and socket imports belong only in the explicit `@maiaos/sdk/node` and
  `@maiaos/sdk/config` subpaths; the browser adapter is `@maiaos/sdk/browser`
  (the operation transport of a page a Node serves) and
  `@maiaos/sdk/browser/effect` (that page's sign-in programs), and the native
  shell adapter is `@maiaos/sdk/shell` (the transport, stream relay and boot
  calls of a page a shell hosts and hands `invoke` to) and
  `@maiaos/sdk/shell/effect` (its `NodeChangeSource`). The shell entry imports
  no webview framework: `invoke` and the channel opener are arguments, and the
  one constant in `shell/lifecycle.ts` holds the native names that carry the
  first host's name. Its public surface names no host, with one exception: the
  ready command's literal from that constant is a member of the command union of
  `ShellLifecycleInvoke`.
- Organize each platform subpath by discovery, transport, admission, and
  subscription contexts as those seams become real; colocate their security
  and resource-lifecycle tests. Do not let one platform file become the SDK's
  hidden composition root.
- The SDK is the only product-client transport boundary. It never reads node
  storage, supervises a runtime, starts a node implicitly, or becomes a second
  source of authority.
- Node discovery reads only the deterministic private descriptor at the path
  derived by `@maiaos/protocol/node-profile`, verifies bounded no-follow
  metadata and expected paths, then authenticates the exact process identity
  before returning a client. It never adopts a lifecycle owner implicitly.
- Public wire and persisted contracts remain schema-first in
  `@maiaos/protocol`. SDK-only request, cancellation, transport, and connection
  abstractions stay here and must not expose Effect implementation types,
  except through the `@maiaos/sdk/config`, `@maiaos/sdk/node/effect`,
  `@maiaos/sdk/browser/effect` and `@maiaos/sdk/shell/effect` entries
  ([D-068](https://maia-os.vllnt.com/en/docs/decisions#d-068)).
- Write each operation as an Effect value in its scope's private `effect.ts`
  entry; the Promise API is a thin facade that runs it once. No `index.ts`
  imports an `effect.ts` entry, so the Promise declarations never reach
  `effect`.
- Use standard `AbortSignal` at the public cancellation boundary. Effect owns
  non-trivial resource cleanup, deadlines, admission limits, interruption, and
  tracing inside adapters.
- Keep adapter telemetry low-cardinality and redacted. Trace attributes may
  carry bounded method/channel/transport/outcome enums and declared limits, but
  never endpoint addresses, paths, credentials, message IDs, payload content,
  or raw platform errors; protocol modules own no runtime telemetry.
- Prefer direct scoped request/response effects plus `Semaphore` admission for
  unary transports. Add a bounded `Queue` only when transport batching or
  competing consumption is measured to help. A subscription consumes the
  server's cursor/gap contract; do not assume a client-side `PubSub` isolates
  slow subscribers or use one as the durable cursor source.
- Validate credentials, endpoints, frames, correlation, and protocol output at
  runtime. Apply hard byte, chunk, connection, queue, and deadline bounds before
  allocation or external I/O, and never include paths, credentials, or raw
  platform errors in public messages. Schema-invalid raw requests use ordinary
  admission and fail before external I/O so they cannot starve lifecycle
  control.
- Prove Node adapters against the real authenticated loopback HTTP/WebSocket
  Node API of the exact built Maia node. In-memory transports prove only the
  neutral client contract, not Node transport compatibility.
