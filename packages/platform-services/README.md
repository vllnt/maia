# `@maiaos/platform-services`

> Status: private source-implemented platform-adapter candidate; Desktop
> node-status, terminal, Workspace, and ephemeral Realtime token adapters are
> not release-qualified.

This package owns reviewed host/native adapters for platform-neutral Maia
client ports. `@maiaos/platform-services/desktop-node-status` composes the
browser-safe public SDK with the dedicated Tauri `node_status` command and caps
requests at 2 KiB and responses at 128 KiB.
`@maiaos/platform-services/desktop-terminal` composes the SDK with the Tauri
`terminal_request` and `terminal_cancel` commands. `@maiaos/platform-services/desktop-workspace` reuses that exact
bounded SDK transport for Workspace context show/select; it adds no native
command. `@maiaos/platform-services/desktop-voice` invokes
`voice_realtime_token`, validates the returned bounded short-lived setup
through client-core and exposes the Workspace context service on
`SingleSessionPlatform`. A source-candidate Pi relay adapter can reuse
`terminal_request` and `terminal_cancel` without a renderer bearer credential,
but production composition keeps that service unavailable.

The adapter does not discover profiles, read connection descriptors, expose
long-lived credentials to JavaScript, supervise the node, or become another
backend. Rust owns descriptor and Gateway credential discovery and authenticated
native I/O. The terminal adapter caps each encoded request at 512 KiB, supplies
a five-second native deadline, forwards cancellation with a per-request opaque
ID, removes abort listeners in `finally`, and fails closed when Tauri is absent.
The voice adapter maps native errors to a small Maia-owned vocabulary and never
returns raw native detail. Neither adapter logs request envelopes, terminal
content, tokens, or credentials.

Only the exact `node.status` read, the 13 active terminal methods, the two
Workspace context methods, and one token-minting command can traverse the
native allowlist. `session.list`,
`voice.pi.relay.preview`, `voice.pi.relay`, and `voice.pi.relay.reconcile`
remain denied pending release qualification of the bound flow and external
adapter.
Windows, observer attach or resync, controller renew, restart, delete,
reconcile, device capabilities, and node supervision are unsupported. Outside the reviewed Desktop host, both
Realtime token issuance and Workspace scope access fail closed.

Run focused verification with Node 24.19.0:

```sh
pnpm --filter @maiaos/platform-services lint
pnpm --filter @maiaos/platform-services typecheck
pnpm --filter @maiaos/platform-services test
pnpm --filter @maiaos/platform-services build
```

The real boundary is additionally checked by `@maiaos/desktop` native tests and
headless WebKit compatibility evidence. See
[Architecture](../../ARCHITECTURE.md),
[Desktop and mobile clients](../../docs/clients/architecture.md), and
[component documentation](../../AGENTS.md#component-map).
