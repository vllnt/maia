# Maia Desktop (`@maiaos/desktop`)

The Maia OS desktop app: a Tauri v2 shell that hosts the shared Expo client, so
you can watch and steer your swarm of AI coding agents (Claude Code and Codex
workers) on the same Maia Node state that the CLI uses.

> **Status:** source candidate, macOS first and Linux second. It is not
> packaged, signed or release-qualified, and it does not start or supervise
> Maia Node.

Desktop is a projection: it renders Node state and submits operations through
`@maiaos/sdk` and a narrow native bridge; it never owns Projects, Sessions,
credentials or durable state. Use it next to the CLI to see Sessions live, read
results and answer questions.

## Run it

You need the repository prerequisites and a running Node (`pnpm dev:node` in a
dev worktree; see the [quick start](../../README.md#quick-start)).

```sh
pnpm dev:setup
pnpm dev:doctor
pnpm dev:desktop
```

`pnpm dev:desktop` starts Expo and Tauri on a loopback port derived from the
worktree path (`-- --port <port>` overrides it). To enable voice, pass a Vercel
AI Gateway key to the Desktop process only:

```sh
AI_GATEWAY_API_KEY='<private Gateway key>' pnpm dev:desktop
```

Without the key, text works and microphone startup fails closed.

## Commands

| Command                    | What it does                                                        |
| -------------------------- | ------------------------------------------------------------------- |
| `pnpm dev:desktop`         | Expo and Tauri in development                                       |
| `pnpm test:desktop`        | Build the Expo export and run the Desktop journey headlessly        |
| `pnpm test:desktop:headed` | Interactive diagnosis; only with explicit authorization             |
| `pnpm build:desktop`       | Unsigned, unbundled native development executable                   |
| `pnpm check:desktop`       | Configuration and security tests, Rust format, Clippy, tests, build |

## Key concepts

- **Local content only.** The single window loads the repository-built
  `apps/client/dist`; no remote document is configured. A strict content
  security policy allows only local transports and the exact Vercel AI Gateway
  WebSocket.
- **Narrow native bridge.** Seven Tauri commands (`node_status`,
  `terminal_request`, `terminal_cancel`, `observation_subscribe`,
  `observation_cancel`, `voice_realtime_token`, `microphone_permission`), no
  plugins, and an allowlist of reviewed Node methods: terminals, Workspace
  context, voice, Session and turn reads, receipts, Workspace containers,
  questions and presentation reads. Every other method fails closed.
- **Credentials stay native.** The Rust process reads the Node's private
  descriptor and credential and adds the bearer itself; the renderer never
  sees them. Voice uses a short-lived Gateway client token minted natively.
- **Live state.** `observation_subscribe` relays the Node's `observe.events`
  WebSocket, which drives the live Session list.
- **No Node lifecycle.** Closing the app does not stop the Node.

## Status and direction

Implemented as source candidates: the Node status view, the live Session list,
Workspace scope and portfolio reads, managed text requests with explicit
confirmation, question answers, voice through Vercel AI Gateway, and a retained
live-terminal bridge that the current route does not mount. Planned: packaging,
signing, notarization and a signed updater (RL5); the full-screen cockpit in
the [UI specification](../../docs/clients/ui.md); and a "Create or Pair Node"
journey for connecting to local and remote Control Nodes, which is designed in
the [client architecture](../../docs/clients/architecture.md) but not
implemented.

## Development

```sh
pnpm --filter @maiaos/desktop lint
pnpm --filter @maiaos/desktop typecheck
pnpm --filter @maiaos/desktop test
pnpm check:desktop
```

Linux builds need the `webkit2gtk-4.1` and `openssl` development packages.
Delete `apps/desktop/src-tauri/target` or `apps/client/dist` to recover from a
corrupted local build; both are rebuilt per worktree.

## Documentation

- [Desktop and mobile client architecture](../../docs/clients/architecture.md)
- [UI specification](../../docs/clients/ui.md)
- [Shared Expo client](../client/README.md) and
  [Desktop platform adapters](../client/src/platform/desktop/README.md)
- [Development guide](../../docs/development.md)

## License

No license has been published yet. All rights reserved.
