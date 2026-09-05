# `@maiaos/client`

> **Status:** Source-implemented credential-free single-session voice,
> read-only Desktop node-status, Workspace scope, and retained terminal
> candidates; not release-qualified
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
and fallback gates.

The current route is a deliberately smaller interim slice: it projects one
point-in-time read-only `node.status`, hydrates the no-identity,
server-authoritative active Workspace context, then mounts one
scope-keyed single-session transcript, optional text composer, microphone and
spoken-feedback controls, and an exact confirmation dialog before any proposed
Pi message. The ready boundary visibly reports the Workspace name, exact focus
project/repository identifiers, and context revision. Desktop can request a
60-second `vcst_` Gateway client token from the reviewed native bridge and then
lazy-load GPT Realtime through Vercel AI Gateway. The exact scope-derived voice
system prompt is passed to that remounted session; the UI does not author or
select context. Replacing scope hard-clears the visible voice projection and media, while a
bounded in-memory recovery registry retains only already-confirmed exact relay
identity for reconciliation; recovery never dispatches automatically, requires
another explicit review action for an undispatched command, and keeps an
uncertain outcome visible until explicit dismissal. Generation guards reject
callbacks from stale scope or Realtime mounts. The renderer never receives the long-lived Gateway
key. Audio and transcripts remain in memory and are not persisted by this
slice. The source candidate obtains a Node-owned preview of the sole eligible
`pi-rpc` Session, enables confirmation only after receiving its short-lived
bound proof, preserves stable command/target identity across remounts and
A-to-B-to-A scope changes, and validates a correlated `voice.pi.relay`
acknowledgement. Production remains review-only because all three native relay
methods and the external Node adapter stay closed pending separate release
qualification.

The target client later presents one `Create or Pair Node` journey and a live
switcher across personal and organization nodes. That surface is planned only:
`@maiaos/client-core` will own bounded node-directory and pinned-context use
cases, platform services will implement the separate bootstrap/secure-storage
ports, and each SDK connection will address one explicit existing node. A
switch never retargets open work, and forgetting a registration never destroys
the node.

The source-implemented terminal candidate remains under
`src/features/terminal` and retains its Effect and Tauri boundaries, but it is
not mounted by the current voice-slice route. iOS, Android, and ordinary
browsers use truthful unavailable voice, session, and Workspace-context
adapters. An unavailable Workspace context is visibly reported without hiding
the bounded text proposal and confirmation surface; it cannot start scoped
Realtime voice or claim delivery. Loading and unexpected Workspace-context
failures block voice rather than using stale or invented scope. The browser
export remains a development/test renderer only and is not a supported product
client.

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
- `src/features/node-status/`: one truthful point-in-time Desktop node-status
  projection;
- `src/features/voice/`: scope-keyed bounded transcript,
  proposal/confirmation reducer, voice controls, generation guards, and lazy
  Gateway Realtime session;
- `src/features/workspace/workspace-scope-boundary.tsx`: authoritative route
  hydration plus loading, unavailable, error, and ready presentation;
- `src/features/terminal/`: retained Effect-owned terminal port, lifecycle,
  polling, bounded renderer, and tests;
- `src/platform/platform-node-status-client.web.tsx`: dedicated bounded
  Tauri-only read-only node-status transport;
- `src/platform/platform-single-session-client.web.tsx`: Tauri token-minting
  adapter plus fail-closed Pi session relay;
- `src/platform/platform-terminal-client.web.tsx`: retained Tauri-only terminal
  transport edge;
- `src/ui/`: shared tokens and primitives;
- `e2e/client.spec.ts`: browser accessibility and interaction coverage.

Remote content must never gain native bridge authority. Desktop renderer assets
are bundled locally; development accepts only the exact configured loopback
origin. Long-lived credentials remain native-side and never enter browser or
async storage, props, logs, or protocol results. Only the bounded ephemeral
Realtime setup may enter renderer memory.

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

## Dependency admission

This slice directly pins `@ai-sdk/react@4.0.82` and
`@ai-sdk/gateway@4.0.64`. The official Vercel packages are required for the
reviewed Realtime hook and Gateway transport. Their locked peer graph resolves
`zod@4.4.3`, but Maia does not use or declare Zod for application contracts;
those remain Effect-owned. The Realtime implementation is lazy and absent from
the initial renderer artifacts. The packages are Apache-2.0 (`@ai-sdk/*`) and
MIT (`zod`); they add no native authority, and removing the voice slice removes
the direct dependencies.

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
