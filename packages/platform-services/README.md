# `@maiaos/platform-services`

> Status: private source-implemented platform-adapter candidate; only the
> macOS-first Desktop terminal adapter exists and it is not release-qualified.

This package owns reviewed host/native adapters for platform-neutral Maia
client ports. Its only implemented export,
`@maiaos/platform-services/desktop-terminal`, composes the browser-safe public
SDK with the Tauri `terminal_request` and `terminal_cancel` commands, then
returns the `@maiaos/client-core` terminal service to the renderer.

The adapter does not discover profiles, read connection descriptors, expose
credentials to JavaScript, supervise the node, or become another backend. Rust
owns descriptor discovery and authenticated IPC. The JavaScript adapter caps
each encoded request at 512 KiB, supplies a five-second native deadline,
forwards cancellation with a per-request opaque ID, removes abort listeners in
`finally`, and fails closed when Tauri is absent. It emits no request envelopes,
terminal content, endpoints, or credentials to logs or public state.

Only the 13 active terminal methods can traverse the native allowlist. Windows,
observer attach/resync, controller renew, restart, delete, reconcile, device
capabilities, and node supervision are unsupported.

Run focused verification with Node 24.19.0:

```sh
pnpm --filter @maiaos/platform-services lint
pnpm --filter @maiaos/platform-services typecheck
pnpm --filter @maiaos/platform-services test
pnpm --filter @maiaos/platform-services build
```

The real boundary is additionally checked by `@maiaos/desktop` native tests and
headless WebKit compatibility evidence. See
[Architecture](../../services/README.md#architecture),
[Desktop/mobile ADE](../../apps/README.md#desktop-mobile-ade), and
[component documentation](../../AGENTS.md#component-catalog).
