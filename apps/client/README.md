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

The [dedicated UI specification](../../docs/clients/ui.md) owns the current
Desktop/mobile target: a top-left scope switcher, the same launcher on Cmd+K,
one Maia/Workspace/Project coordinator chat on the left and scoped work on the
right. Mobile keeps chat primary and opens Work as a sheet. Users can manage
workers directly there, but never open worker or ordinary-Session chats in this
product launcher. There is no permanent sidebar or mandatory canvas. Each scope
restores its own coordinator history; Node's other Session capabilities remain.
Text is the default; optional voice addresses the selected coordinator and the
microphone starts off. This supersedes the older canvas-first/multi-chat navigation
proposal, not the existing source status, authority or platform qualification gates.
It is a documentation target, not the currently mounted interim slice below.

The central surface exposes managed text requests first: select an exact idle
Node Session, write a request, preview, then explicitly confirm. Results are
checked manually; this is not streaming chat or persisted conversation history.
Unavailable platforms say so without offering a fake send. A secondary microphone
control retains the in-memory voice transcript. **Advanced** contains Workspace
details, spoken-feedback preferences, and the explicitly review-only external Pi
relay composer. Managed reviews and uncertain outcomes remain visible when it
is collapsed; Pi confirmation remains a modal.
Voice errors retain selectable text and an Effect-backed **Copy error** action.
Startup projects typed failures inside Effect with bounded microphone,
Gateway-token, or Node-context phase/reason codes. Offline Node, incompatible
setup, missing Gateway configuration, stale Workspace, and microphone denial
have distinct actionable text; raw errors and credentials are never copied.
A headless exported WebKit denial journey verifies the mounted microphone
startup and copy-action visibility with inert capture, not macOS permissions
or physical audio.
Ordinary voice chat does not require selecting a managed Session.

The current route is a deliberately smaller interim slice: it projects one
point-in-time read-only `node.status`, hydrates the no-identity,
server-authoritative active Workspace context, then mounts one responsive,
scope-keyed single-session transcript, secondary text composer, bottom-centered
microphone/spoken-feedback dock, and an exact confirmation dialog before any
proposed Pi message. Narrow portrait layouts stack controls without horizontal
overflow; phone landscape and Desktop use available horizontal space. The ready
boundary visibly reports the Workspace name, exact focus project/repository
identifiers, and context revision, with an accessible modal switcher over the
exact server-reported focus members. Desktop can request a
60-second `vcst_` Gateway client token from the reviewed native bridge and then
lazy-load GPT Realtime through Vercel AI Gateway. Maia Node supplies the
versioned prompt, exact protocol-generated `maia` tool, and ephemeral scope
through the SDK; the UI only transports them to the remounted session and
forwards raw tool calls. Replacing scope hard-clears the visible voice
projection and media, while a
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
acknowledgement. Production remains review-only: the exact native methods are
only an authenticated transport to Maia Node, all relay results remain
release-disabled, and final dispatch fails closed while the external Node relay
adapter is absent pending separate qualification. The protocol's static voice
feature registry records this reviewed Desktop projection and explicitly no
native-mobile projection; it does not grant the renderer authority or change
those runtime gates.

Each admitted activation owns a distinct official `ai@7.0.79` SDK session,
state projection and callback scope. Spoken-feedback toggles retain the active
session and send updates instead of replacing its SDK store. Setup
starts text-only; the connected session update applies the current feedback
preference. Headless WebKit coverage uses inert platform adapters to verify that keyboard
mute/unmute during connection setup preserves the socket and microphone capture
without minting another token. This is exported-renderer evidence, not live
Gateway audio or native-device qualification.

Cleanup/setup replay shares an Effect semaphore per keyed Realtime mount. Its
scoped connection retains the permit through pending SDK connect settlement and
cleanup, so late old cleanup cannot disconnect a replacement. Teardown stops an
already-created socket while waiting for settlement; cancelling a queued replay
does not touch the current owner. Each activation captures its SDK session
instead of disconnecting through a mutable reference. Effect-controlled tests
cover successful and rejected late settlement, cancellation, scoped release, and
independent mounts; the replacement-survival regression now passes.

The SDK has no connect cancellation signal. A never-settling connect therefore
continues to block replay on that mount; no timeout or forced-cancellation
behavior is claimed. An inert installed-SDK fixture establishes that setup-fetch
failure invokes SDK `onError` and resolves `connect()` rather than rejecting.
The supervisor now admits that callback only for a non-aborted permit owner;
queued replacements do not own the permit. Terminal error projection happens
in the same callback, not through a potentially delayed React store snapshot.
The adapter regression preserves current-owner errors while suppressing an
aborted owner's setup error. Fresh exported WebKit coverage also drives the
installed SDK through one synthetic setup-fetch failure: the UI reports safe
unavailability, stops the microphone fixture without creating a socket, and
allows a new attempt with a fresh ephemeral token. All five Desktop WebKit
journeys pass. This verifies setup failure and retry, not overlapping
cleanup/setup replay in the renderer, native React replay, live Gateway/audio,
or stale WebSocket callbacks after ownership has transferred.

A separate native headless WebKit fixture reproduced an ownership defect with
the installed SDK and the previous shared-session supervisor. Closing A's
still-connecting socket releases its permit; B acquires it before awaiting its
setup fetch. A's later native error then mutates the reused SDK session to
`error` and reports against B before B's socket is constructed. The SDK guards
old socket close events, but not error events. Current-owner setup-error tests
do not cover this race. The repair uses distinct SDK session/state and immutable
callback ownership per admitted activation, not blanket suppression of setup
errors. Revocation blocks stale projections and tool results; scoped disposal
waits for tool cleanup as well as setup settlement. The approved direct `ai@7.0.79` dependency provides its public session
class; SDK transport, reducer and audio implementations remain unchanged.
The native headless WebKit regression now observes A's late error after B takes
ownership without notifying B or changing B's connecting state. This fixture is
not a full React/Tauri or live Gateway/audio qualification.

The installed Expo web preset's loose object-spread transform copies Effect's
prototype getter as `undefined`, breaking Layer provisioning. `babel.config.ts`
preserves spec-compliant spread for the installed Effect package on web, without
changing native transforms or dependency versions. The transform tests check
accessor and Context merge behavior, plus the override's package/platform
boundary; the unconfigured preset remains a negative control. Headless Chromium
and WebKit tests verify public Layer provisioning and scoped cleanup in the fresh
export. All 15 headless journeys pass with the activation-owned connection repair, including
voice startup, spoken-feedback toggles, and Workspace transitions.

The transform checks run in the client unit suite and can also run directly:

```bash
pnpm --filter @maiaos/client exec node --test scripts/effect-context-transform.test.ts
```

The target client later presents one `Create or Pair Node` journey and a live
switcher across personal and organization nodes. That surface is planned only:
`@maiaos/client-core` will own bounded node-directory and pinned-context use
cases, client platform adapters will implement the separate bootstrap/secure-storage
ports, and each SDK connection will address one explicit existing node. A
switch never retargets open work, and forgetting a registration never destroys
the node.

The source-implemented terminal candidate remains under
`src/features/terminal` and retains its Effect and Tauri boundaries, but it is
not mounted by the current voice-slice route. It is kept for later Live Session
streaming. The earlier unmounted workbench prototype (fixture data, panes,
navigation and command launcher) was removed. iOS, Android, and ordinary
browsers use truthful unavailable voice, session, and Workspace-context
adapters. An unavailable Workspace context is visibly reported without hiding
the bounded text proposal and confirmation surface; it cannot start scoped
Realtime voice or claim delivery. Loading and unexpected Workspace-context
failures block voice rather than using stale or invented scope. Workspace load
errors offer a keyboard-accessible **Copy error** action for exactly the visible
public diagnostic, excluding raw transport errors and credentials. Clipboard
success is acknowledged only after the write completes; unavailable access
shows a manual-copy hint and leaves the error text selectable. Exported WebKit
tests cover an injected browser clipboard success and missing capability, not
native clipboard integration or operating-system clipboard contents. The browser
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
- client-side projections and presentation models;
- platform-specific product behavior when web/native behavior genuinely
  differs.

It must not own node authority, runtime supervision, provider APIs, durable
domain truth, direct node transports, broad credentials, or Tauri native
capabilities. Node-facing behavior consumes `@maiaos/client-core` use cases and
injected adapters in `src/platform`; only the explicit Desktop edge composes
the browser-safe SDK with reviewed Tauri commands. Features and routes never
invoke native commands or read Node descriptors. Client caches and UI state
remain rebuildable projections.

The signed iOS/Android app may later contain a separate device-capability-host
edge, but renderer features remain ordinary clients. The host role uses a
distinct identity, grant, lifecycle, and audited native adapter; OS permission
does not become client authority. No host surface is implemented here.

## Managed text request candidate

The mounted managed-session selector offers a separate, explicitly labelled text
fallback for an exact idle Node Session and revision. Preview displays Node's
canonical text, target, revision, and confirmation expiry. Only an explicit
Confirm managed send action consumes the controller-retained pending capability;
proofs never enter React state, the DOM, or transcripts. Editing, selecting,
refreshing, cancelling, and Workspace remounts invalidate review and fence late
responses. Duplicate in-flight actions do not dispatch again. A receipt is shown
as queued, not completed; failed confirmation is conservatively uncertain and
never automatically retried. Explicit **Check receipt** retains the original private
command identity and uses read-only SDK `receipt.get`, validating both receipt and
nested turn identity before showing queued status. Missing or mismatched evidence
remains uncertain, never retry-safe. Recovery does not refresh voice authority and
is fenced by selection and Workspace ownership. Desktop uses public SDK operations over the existing
native transport; ordinary browser and mobile remain unavailable without a fixture.
The external Pi relay composer is unchanged. The shared scope-owned controller
now accepts managed voice previews: explicitly select an idle Session, choose
Use for voice, then connect. The activation captures the original Node context,
Session revision and tool-call ID. Selection changes fence that route without
external-relay fallback; reconnect to capture a new target. Managed `ask` stages
the same review card and returns a separately versioned proof-free managed
preview result. On a captured managed route, model `status` reads only that activation's retained
confirmed turn through SDK `turn.show`; without a submission it reports no managed
turn, never global Node status. Selection/Workspace changes fence reads; read
failure reports unknown while preserving the receipt. Results carry exact Node
phase and at most 2,048 UTF-8 bytes of untrusted agent output with an explicit
truncation flag, no proof or confirmation authority. Existing SDK feedback mode
owns response continuation; no polling or extra audio request is added.
Confirmation remains a physical UI action. Activation cleanup revokes pending
voice review. Duplicate calls reuse the pending preview, while changed inputs
with the same ID fail closed. This candidate is
not native UI, provider, microphone, or release qualification. Fresh exported
WebKit coverage drives the installed SDK from managed ask through physical
confirmation to status returning synthetic Node completion text; existing
spoken-feedback toggle coverage also passes. No live audio is qualified.

## Read-only portfolio candidate

The navigation sidebar mounts SDK-backed human Workspace (`container_*`), Project,
and Session reads. Each page retains at most 20 rows; pagination and resource
selection are explicit. Session details label legacy `workspace_*` identity as
**Execution Workspace**, not a human Workspace container. Membership and revision
checks fence Project reads; cancelled or replaced views discard late results.
Missing platform, transport, authorization, or valid responses never use fixtures.
Portfolio browsing does not call `workspace.select`, retarget conversation/voice,
change drafts or previews, or invent a coordinator Session. Project mutation UI
and scoped conversations remain absent. This is a source candidate pending native
and independent qualification.

## Demo Automations

Project and Workspace inspector views include an explicitly labelled Automations demo.
It requires a Node-supplied accessible scope; unavailable context never receives sample data.
One simulated-running sample and up to ten local entries per exact scope are shown
(forty local entries total). Name, instruction, and schedule-description fields are
bounded plain text, not executable schedules. Creation and cancellation are local
presentation only: no Node operation, timers, execution, or persistence. Reload or
scope-owner teardown clears entries. Project and Workspace entries remain isolated.
This demo does not qualify an automation runtime or change confirmation safeguards.

## Current surface

- `src/app/_layout.tsx`: Expo Router application layout;
- `src/app/index.tsx`: current route entry;
- `src/features/node-status/`: one truthful point-in-time Desktop node-status
  projection;
- `src/features/voice/`: scope-keyed bounded transcript,
  proposal/confirmation reducer, Node-result staging guards, responsive voice
  controls, generation guards, platform capture contract, and lazy Gateway
  Realtime session;
- `src/features/workspace/workspace-scope-boundary.tsx`: authoritative route
  hydration plus loading, unavailable, error, and ready presentation;
- `src/features/terminal/`: retained Effect-owned terminal port, lifecycle,
  polling, bounded renderer, and tests;
- [`src/platform/desktop/`](./src/platform/desktop/README.md): the bounded
  Desktop adapters and their tests, colocated with this sole consumer rather
  than a separate package;
- `src/platform/platform-node-status-client.web.tsx`: dedicated bounded
  Tauri-only read-only node-status transport;
- `src/platform/platform-single-session-client.web.tsx`: Tauri token-minting
  adapter plus SDK-backed Workspace/orchestrator requests and fail-closed Pi
  session relay;
- `src/platform/platform-voice-input.web.ts`: scoped browser-media capture used
  only after the Desktop capability gate, which requests OS microphone
  permission through the Desktop adapter; the native counterpart fails closed
  until mobile audio and transport are qualified;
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
committed or treated as evidence of a connected Maia workflow. The client E2E
command rebuilds that export before Playwright runs, and CI gates the same fresh
renderer journey. Live Node, Tauri, and physical-device tests arrive only with
their owning protocol/client slices.
Native mobile work uses an Expo development build from its first real
capability; Expo Go cannot qualify audio, push, deep links, secure storage,
WebRTC, or packaging.

## Dependency admission

The Desktop edge retains the already-admitted `@tauri-apps/api@2.11.1` and
workspace `@maiaos/sdk` dependencies formerly owned by the private
platform-services package. Relocation adds no dependency version, native
command, permission, or network authority. Source-boundary tests restrict SDK
and Tauri imports to `src/platform/desktop`; only the three `.web.tsx`
projections select these adapters. Native mobile remains fail-closed.

This slice directly pins `ai@7.0.79` and `@ai-sdk/gateway@4.0.64`. The Realtime adapter now uses the official `ai` public
session class instead of the React hook so each activation owns its SDK state;
Gateway supplies the model transport. Declaring `ai` directly is approved and
changes no resolved package version. The locked peer graph resolves `zod@4.4.3`,
but Maia does not use or declare Zod for application contracts; those remain
Effect-owned. The Realtime implementation is lazy and absent from the initial
renderer artifacts. The packages are Apache-2.0 (`ai`, `@ai-sdk/*`) and MIT
(`zod`); they add no native authority.

## Related documentation

- [Documentation index](../../README.md#repository-map)
- [Component documentation contract](../../AGENTS.md#component-map)
- [Canonical roadmap](../../ROADMAP.md)
- [Desktop and mobile client architecture](../../docs/clients/architecture.md)
- [System architecture](../../ARCHITECTURE.md)
- [Platform stack](../../docs/clients/architecture.md#closed-platform-decision)
- [Device capabilities](../../docs/clients/architecture.md#platform-ports)
- [Control and Execution Node boundaries](../../docs/operations.md#supported-v1-topology)
- [Repository rules](../../AGENTS.md)
