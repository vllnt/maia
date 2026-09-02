# `@maiaos/client-core`

> Status: private source-implemented client-core candidate; its terminal slice
> is macOS Desktop-first and is not release-qualified.

This package owns platform-neutral client use cases and projections that sit
between product renderers and `@maiaos/sdk`. Its implemented surface is limited
to `@maiaos/client-core/terminal` and `terminal-unavailable`: an Effect v4 service
for the 13 active node-owned terminal methods, typed renderer-safe failures,
conservative mutation deadlines, interruption propagation, and a fail-closed
offline implementation.

It does not own a transport, credentials, native APIs, node lifecycle,
durability, or terminal authority. The SDK remains the public protocol client
and the node remains the only authoritative terminal backend. Observer attach,
resync, controller renew, restart, delete, and reconcile are not exported.

The target surface adds the Effect-owned authenticated observation
subscription, bounded view store, reconnect/reset policy, voice transport use
cases, and explicit Node profile handling needed by the shared Expo client.
Pure reducers project Node snapshots and records into the Swarm Canvas scene,
coverage, focus, and timeline. They remain rebuildable client state and do not
create durable resources, infer health, or expose Tauri/Expo APIs. See the
[Desktop and mobile client architecture](../../docs/clients/architecture.md).

Every request receives a bounded unique message ID and a 5.5-second client
deadline. Query timeouts are retryable; mutating timeouts are projected as
`outcome_unknown` and must be permanently fenced by the caller. Effect
interruption is forwarded to the SDK `AbortSignal`; it never converts an
unknown post-dispatch mutation into cancellation success. Errors contain only
operation, reason, and bounded operator-facing detail; terminal content,
credentials, endpoints, and request envelopes are not logged here.

The package is composed by `@maiaos/client` through its exported Effect-returning
service facade:

```ts
import { makeTerminalClientService } from "@maiaos/client-core/terminal";
```

Run focused verification with Node 24.19.0:

```sh
pnpm --filter @maiaos/client-core lint
pnpm --filter @maiaos/client-core typecheck
pnpm --filter @maiaos/client-core test
pnpm --filter @maiaos/client-core build
```

See [Architecture](../../ARCHITECTURE.md),
[Desktop and mobile clients](../../docs/clients/architecture.md), and
[component documentation](../../AGENTS.md#component-map).
