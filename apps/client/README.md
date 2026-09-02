# `@maiaos/client`

> **Status:** Source-implemented Desktop live-terminal client candidate and UI
> prototype; not release-qualified
> **Kind:** Private Expo Router application

`@maiaos/client` is the one shared Expo product application for the
Tauri-hosted Desktop renderer and native iOS/Android builds. Desktop is
delivered first; mobile follows immediately from the same product features,
client-core use cases, design system, and protocol. The Expo web export is
local Tauri content and a headless test artifact, not a standalone web control
application.

The target is a complete voice-first cockpit on Desktop and mobile/tablet, not
a notification-only or read-only companion. It keeps one accessible infinite
2D Swarm Canvas visible and opens focus, timeline, evidence, confirmation, and
settings as overlays rather than page navigation. An optional 3D renderer must
consume the same scene contract and pass separate accessibility, power, scale,
and fallback gates. The current package renders a fixture-backed workspace
prototype and proves the initial Expo/React Native web toolchain, responsive
layout, accessibility checks, and shared presentation model. It does not
connect to `maia-node`, authenticate a device, start a Session, or expose the
release-qualified cockpit.

The target client later presents one `Create or Pair Node` journey and a live
switcher across personal and organization nodes. That surface is planned only:
`@maiaos/client-core` will own bounded node-directory and pinned-context use
cases, platform services will implement the separate bootstrap/secure-storage
ports, and each SDK connection will address one explicit existing node. A
switch never retargets open work, and forgetting a registration never destroys
the node.

The Tauri-hosted Desktop renderer now has a source-implemented terminal
candidate. It
consumes the Effect terminal use case in `@maiaos/client-core`; the reviewed
`@maiaos/platform-services` Desktop adapter alone composes the browser-safe SDK
transport with Tauri. The renderer never receives a node descriptor or bearer
token. Desktop chrome is terminal-first: one compact dark tab strip, no
permanent prototype banner, sidebar, or inspector, and compact attach/create
controls inside the unattached terminal state. Transport availability is
reported only by the public SDK projection, including a truthful browser-preview
warning when Desktop transport is absent. The UI supports bounded
terminal tabs and panes, mounts xterm lazily for only the active pane, and
detaches hidden panes without closing their node-owned terminal. iOS and
Android still use the truthful unavailable adapter. An ordinary browser is a
development/test renderer only and is not a supported product client.

The only callable terminal methods are create, list, show, events list, read,
controller request/request show/acquire/release, input write, resize, signal,
and close. Observer attach/check/detach/resync, controller renew, restart,
delete, and mutation reconcile are unavailable. A durable event gap or unknown
mutation outcome permanently fences that projected tab and requires explicit
recovery. Renderer saturation instead enters a persistent in-app recovery
state: the rejected batch does not advance its durable cursor, and the operator
can explicitly remount an empty renderer and reread bounded durable output from
cursor zero. The UI never maps an event cursor into the chunk-cursor domain or
silently replays a mutation.

## Ownership

This application owns:

- Expo Router routes and product-client composition;
- shared React Native presentation and accessible UI primitives;
- client-side projections and fixture models used by the prototype;
- platform-specific product behavior when web/native behavior genuinely
  differs.

It must not own node authority, runtime supervision, provider APIs, durable
domain truth, direct node transports, broad credentials, or Tauri native
capabilities. Node-facing behavior consumes `@maiaos/client-core` use cases and
injected platform-service adapters; client caches and UI state remain
rebuildable projections.

The signed iOS/Android app may later contain a separate device-capability-host
edge, but renderer features remain ordinary clients. The host role uses a
distinct identity, grant, lifecycle, and audited native adapter; OS permission
does not become client authority. No host surface is implemented here.

## Current surface

- `src/app/_layout.tsx`: Expo Router application layout;
- `src/app/index.tsx`: current route entry;
- `src/features/workspace/client-prototype.tsx`: fixture-backed workspace UI;
- `src/features/terminal/`: Effect-owned terminal port, lifecycle, polling,
  bounded renderer, and tests;
- `src/platform/platform-terminal-client.web.tsx`: Tauri-only transport edge;
- `src/ui/`: shared tokens and primitives;
- `e2e/client.spec.ts`: browser accessibility and interaction coverage.

Remote content must never gain native bridge authority. Desktop renderer assets
are bundled locally; development accepts only the exact configured loopback
origin. Credentials remain in node-owned private files read by Rust and never
enter browser/async storage, props, logs, or protocol results.

## Development

From the repository root:

```bash
pnpm --filter @maiaos/client dev
pnpm --filter @maiaos/client lint
pnpm --filter @maiaos/client typecheck
pnpm --filter @maiaos/client test
pnpm --filter @maiaos/client build
pnpm test:e2e:client
```

The web build exports to `apps/client/dist`. Generated output is not product
authority, must not be deployed as a control application, and must not be
committed or treated as evidence of a connected Maia workflow. End-to-end
tests exercise the built renderer surface; live Node, Tauri, and
physical-device tests arrive only with their owning protocol/client slices.
Native mobile work uses an Expo development build from its first real
capability; Expo Go cannot qualify audio, push, deep links, secure storage,
WebRTC, or packaging.

## Related documentation

- [Documentation index](../../README.md#repository-map)
- [Component documentation contract](../../AGENTS.md#component-map)
- [Canonical roadmap](../../ROADMAP.md)
- [Desktop and mobile client architecture](../../docs/clients/architecture.md)
- [System architecture](../../services/README.md#architecture)
- [Technology stack](../../packages/README.md#tech-stack)
- [Device capabilities](../../services/README.md#device-capabilities)
- [Node creation/switching and federation boundaries](../../services/README.md#federation)
- [Repository rules](../../AGENTS.md)
