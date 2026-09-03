# `@maiaos/client-core`

> Status: private source-implemented client-core candidate; its node-status,
> terminal, and single-session voice contracts are not release-qualified.

This package owns platform-neutral client use cases and projections that sit
between product renderers and `@maiaos/sdk`. Its implemented surface includes
`@maiaos/client-core/node-status`, `terminal`, `terminal-unavailable`, and
`single-session`. Node status owns one read-only Effect request and projects the
validated protocol result into bounded lifecycle, storage, admission, and
process-pressure fields without polling or inferring health. `single-session`
owns the Effect service and strict bounded validation for ephemeral
Realtime setup plus local voice proposals. Its token service is fail-closed by
default; it deliberately defines no external Pi relay request or receipt.

It does not own a transport, credentials, native APIs, node lifecycle,
durability, terminal authority, or Pi session authority. The SDK remains the
public protocol client and the node remains the only authoritative terminal
backend. Realtime setup admits only the pinned Gateway WSS endpoint, `vcst_`
tokens, a bounded near-term expiry, and an empty tool list. Local proposals are
non-empty and capped at 4 KiB; they are not protocol operations or evidence of
delivery. Observer
attach, resync, controller renew, restart, delete, and reconcile are not
exported.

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
import { makeNodeStatusClientService } from "@maiaos/client-core/node-status";
import { makeTerminalClientService } from "@maiaos/client-core/terminal";
import { validateVoiceProposal } from "@maiaos/client-core/single-session";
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
