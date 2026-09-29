# Desktop and mobile clients

> **Target status:** accepted implementation specification. The current Expo
> renderer and Tauri shell include credential-free single-session voice and
> read-only local Node status slices, but they do not implement the complete
> cockpit described here and are not release-qualified.

This document defines Maia Desktop and Maia Mobile as two presentations of one
text-default client with optional voice in every conversation. Users may primarily
work by voice, but text is a complete independent input and fallback. Desktop is delivered first. Mobile follows immediately from
the same Expo application, protocol, SDK, client-core use cases, scene model,
and design system.

The product has no web control application. The Expo web export exists only as
the renderer embedded in the Tauri desktop binary and as a headless test
artifact. The public `apps/site` application remains documentation and
marketing only.

## Closed platform decision

| Concern                   | V1 decision                                                               | Reason                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| shared application        | one Expo/React Native application in `apps/client`                        | shares product features, interaction state, tokens, and accessibility behavior                                       |
| macOS desktop             | Tauri v2 in `apps/desktop` hosts the local Expo web export                | preserves the existing narrow native shell and does not add a second React Native platform                           |
| iOS and Android           | native Expo development and production builds from `apps/client`          | supports reviewed native audio, notification, deep-link, and secure-storage adapters                                 |
| Expo Go                   | prototype convenience only; never a product, integration, or release gate | it has a fixed native module set and cannot prove the required production capabilities                               |
| React Native macOS        | not used in v1                                                            | it is a separate out-of-tree React Native platform and would create another native renderer and qualification matrix |
| Tauri mobile              | not used in v1                                                            | Expo is the selected mobile host; using both would duplicate native adapters and release work                        |
| standalone browser client | unsupported                                                               | the operator surface is desktop first and must not expose a public browser authority boundary                        |
| primary visualization     | accessible 2D infinite Swarm Canvas                                       | lower cognitive and rendering cost; supports semantic zoom and large topologies                                      |
| 3D visualization          | optional later renderer behind the same scene port                        | it must pass the 2D renderer's scale, accessibility, power, and interaction gates before admission                   |

Expo officially targets Android, iOS, and web; it does not make Expo the macOS
host. Expo also recommends development builds, rather than Expo Go, for real
applications and custom native capabilities. React Native macOS is a distinct
out-of-tree platform. These upstream boundaries support the decision above:

- [Expo development builds](https://docs.expo.dev/develop/development-builds/introduction/)
- [Expo Go and development-build limitations](https://docs.expo.dev/develop/development-builds/faq/)
- [Expo custom native code](https://docs.expo.dev/workflow/customizing/)
- [Expo audio and background recording](https://docs.expo.dev/versions/latest/sdk/audio/)
- [Expo push-notification constraints](https://docs.expo.dev/push-notifications/what-you-need-to-know/)
- [React Native macOS](https://microsoft.github.io/react-native-macos/docs/intro)
- [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/)

This platform decision itself adds no dependency. The user now selects json-render
for full product-view composition under the [presentation runtime contract](./presentation-runtime.md).
Exact packages/versions, Effect-schema compatibility, native parity and transitive
closure still require admission against the real slice; nothing is installed by
this specification.

## Product intent

The primary human interface is one persistent cockpit, not a collection of
pages. It answers four questions continuously:

1. What is the Swarm doing now?
2. Which Project, Workspace, Agent Session, activation, Routine, worker, or
   Node needs attention?
3. What evidence supports the displayed state?
4. What exact target will receive the next spoken or explicit operation?

Desktop is the complete administrator cockpit. Mobile is the same control
plane optimized for voice, alerts, focused inspection, and safe intervention.
Neither client requires users to micromanage each Session. The operator can
address a global conversation or open an exact Workspace/Project coordinator,
worker or ordinary Session and type or speak directly to it. Global routing is
explicit and authorized, not a mandatory intermediary for worker conversations.
Both modes use normal Node operations and the same durable message ownership.

**R3 target:** Workspace navigation exposes ordinary Workspace-owned conversations
separately from Project conversations and the optional Workspace coordinator.
An empty Workspace may have multiple ordinary Sessions without a Project,
repository or Execution Environment; do not disable creation behind a Project
picker or coordinator setup. Show the exact Workspace owner before submission;
use admitted Session SDK operations rather than the legacy execution
`workspace.select` or a parallel chat store. List/history/reopen are bounded and
authorized. Reopening history is not automatic activation or archive restoration.
Keep drafts, pending actions and optional voice bound to the exact Session;
navigation, Project creation or delegation must not move its history/owner or
reuse a sibling Session's private context. Creation/continuation remain visibly
unavailable until their [owner contracts](../reference/contracts.md#ordinary-workspace-session-ownership)
and surface gates qualify. Text-first acceptance includes WP-20/21 and DF-22.

Project and Workspace coordinators must also learn from normal submitted
communication and evidenced work: automatically maintain scoped knowledge,
memory and reusable Skills, then equip later workers without repeated onboarding.
After bounded learning-policy consent, routine eligible updates need no per-item
save/approval. The knowledge view shows what was learned, why, its exact scope and
revision, actual use, correction/pinning, pause/forget controls and explicit
Project-to-Workspace promotion. Node owns learning/admission; the renderer never
mines chat history or publishes instructions independently. See the
[coordinator learning contract](../maia-agent/coordinator-learning.md) and PF-06/DF-06;
this remains planned behavior, not a shipped capability.

## Full json-render presentation runtime

**User-approved R9a target, not current implementation.** The
[presentation runtime specification](./presentation-runtime.md) owns the full
view-to-SDK/input-output inventory, catalog migration, voice journey, independent
client views and measured multi-client failure/performance isolation. json-render
is the shared composition path for every product view, including deterministic
shells and registered trusted/specialized components, not only generated chat
cards. Platform bootstrap and minimal renderer-crash recovery are narrow declared
exceptions; native/media/terminal/canvas engines are not rewritten as JSON logic.

The global Maia coordinator is personal/user-level within an exact Node authority,
not a Project or a client process. Its canonical home Session and admitted work
survive UI disconnects; idle does not require a running model. Same user/history
and one versioned catalog do not imply one shared mutable view: each connected
client retains independently authorized focus, pins, drafts, media and cursors.
Node supplies typed versioned presentation specifications through the public SDK,
separate from authoritative resource updates. Client-core owns scoped Effect
consumption and json-render mounts approved local components. No generated code,
renderer-owned backend, credential export or model-generated confirmation authority.

Jev is the intended semantic selector/ranker over Node-authorized candidates;
deterministic code composes the specification. Exact requests and disabled/failed
evaluation retain deterministic views and complete manual controls. Optional
presentation jobs cannot block Node control, workers or healthy clients: isolate
process-risk work, cap per-client/principal/global resources, enforce fair admission,
and disconnect saturated consumers with explicit reset. PF-27/DF-27 and PF-28/DF-28
qualify this target; separate processes alone do not prove zero shared-host contention.

## Adaptive focus and presentation

**R1/R9a/R10b target, not implemented adaptive behavior.** Node builds an
[authorized graph snapshot](../maia-node/architecture.md#authoritative-graph-snapshots-and-semantic-views)
from recorded entities/edges. The same public SDK snapshot supports list, graph,
chat and worker views, with exact identities, revisions, per-owner watermarks,
coverage and bounded expansion. No graph database or client-derived runtime truth.

The admitted Jev consumer can select eligible targets, rank a candidate subgraph
or recommend existing component IDs/panels/filters. It does not generate React,
CSS, executable layouts, ownership, health or completion. Semantic annotations
remain visibly inferred and separate from recorded dependencies. Required failures,
approvals and unknown outcomes cannot disappear because of a relevance score.

An explicit "show this Project" request may change focus after exact authorized
resolution. Ambiguous names ask for clarification; existing exact selections need
no inference. Bind the proposal to the client/Session and selection generation,
source revisions and policy, then reject it if a newer user action, pin, draft
context or target change invalidates it. Background suggestions cannot steal focus,
clear drafts or move confirmations. Navigation and accessibility remain stable;
model failure retains deterministic manual views and exposes affected AI mode as
unavailable. Focus is presentation, not command retargeting or authority. The
[focus snapshot contract](./presentation-runtime.md#client-focus-graphs-and-input-binding)
defines independent ephemeral device graphs, input binding and privacy; the
[Swarm feedback policy](../maia-swarm/architecture.md#journal-driven-acknowledgements-and-feedback)
defines selective visual/text/voice delivery. All side effects belong to client-core
Effect programs, not React event-handler orchestration.

The human client's broad portfolio is not the attached coordinator's context.
Inspecting a Project does not retarget the conversation. Explicitly switching to
its coordinator attaches that Project's distinct brain and scoped history; neither
a browse nor a switch may inject the sidebar's other names, counts or cached
content into that Session, its voice context or evaluation requests. Workspace brains see only their
own Project directory; Project brains cannot discover siblings. Their ownership
is defined by [Swarm](../maia-swarm/architecture.md#coordinator-ownership-and-visibility).
Full provenance can stay in protected Node audit while client/model projections
omit inaccessible identifiers. Tests belong to PF-22/DF-22 and PF-24/DF-24.

## Product topology and authority

```text
                              Control Node
                    durable state, policy, receipts,
                    observation snapshots and streams
                                  ^
                                  |
                          @maiaos/sdk only
                                  |
                       @maiaos/client-core
                 Effect resources + pure projections
                                  |
                         apps/client (Expo)
                    shared features and design system
                         /                    \
                        /                      \
          apps/desktop (Tauri)          iOS / Android binary
            macOS first                    Expo build
```

The requested deployment places that Control Node on the user's **master VPS**.
The full Desktop app pairs to it as a user/device client; a separate enrolled
execution-only process on the Desktop computer runs local-to-user workers. The
VPS can run its own workers and assign other enrolled servers. Closing Desktop
must not stop server-owned work; laptop sleep and Control outage remain distinct
stale/recovery cases. There is no automatic local authority fallback or SSH-based
control. The VPS Linux/secret-store/service/containment and laptop OS profiles
must qualify independently. See the [master VPS roadmap](../../ROADMAP.md#master-vps-and-full-desktop-delivery)
and [PF-21](./portfolio-user-stories.md#pf-21--fully-manage-laptop-and-vps-workers-from-desktop).

The Control Node remains the only authority for identity, health, lifecycle,
policy, Sessions, Swarm scheduling, operation results, confirmations, events,
and receipts. The ownership and compatibility proposal for team Workspaces,
independently authorized Control Nodes, and pinned open work is
[Team Workspaces and multiple Control Nodes](../team-workspaces-and-control-nodes.md).
The clients own only rebuildable presentation state:

- selected and focused resources;
- camera position, zoom, local scene layout, open overlays, and inspector size;
- bounded drafts and pending local interaction state;
- non-authoritative preferences such as theme, reduced motion, and graph mode;
- a bounded, policy-permitted cache that is discarded or rebuilt after a gap.

A color, animation, cached object, speech transcript, canvas edge, or local
notification can never establish success, health, ownership, or permission.
Every consequential action is a generated Maia operation and follows the same
preview, explicit confirmation, compare-and-set/idempotency, and receipt path
as the CLI.

## Component boundaries

| Owner                      | Owns                                                                                                                             | Must not own                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `packages/protocol`        | wire schemas, operations, events, receipts, risk and exposure policy                                                             | React, Tauri, Expo, layout, platform APIs                                  |
| `packages/sdk`             | authenticated IPC/HTTP/WSS requests, snapshots, streams, cursors, typed failures                                                 | UI state, native APIs, durable truth                                       |
| `packages/client-core`     | Effect connection/subscription services, bounded client projections, reconnect policy, typed client use cases                    | React rendering, Tauri, Expo modules, Node storage                         |
| `apps/client`              | universal Expo composition, voice cockpit, Swarm Canvas features, inspectors, design tokens, platform-neutral presentation rules | direct transport, credentials, provider SDKs, process or filesystem access |
| `apps/client/src/platform` | narrow native/web implementations of declared client ports                                                                       | business decisions or ambient authority                                    |
| `apps/desktop`             | Tauri window, local assets, trusted-origin checks, reviewed native bridge and packaging                                          | Node state, business operations, broad filesystem/shell access             |
| `apps/site`                | public documentation and marketing                                                                                               | authenticated product control, live Node access, client reuse as a web app |

No new shared UI package is created in v1. `apps/client` is already the two
platforms' real consumer. A package may be extracted only after another real
application consumes the same boundary.

## One cockpit, no page navigation

`apps/client` keeps one product route. Expo Router remains composition and
deep-link infrastructure; it does not create a page hierarchy. A deep link or
notification resolves an exact resource and updates cockpit focus in place.

The desktop window contains these layers:

```text
+-----------------------------------------------------------------------+
| Node/Swarm state | focused target | voice state | alerts | connection |
+-----------------------------------------------------------------------+
|                                                                       |
|                         infinite Swarm Canvas                         |
|                                                                       |
|         [Project] -- [Agent Session] -- [activation] -- [worker]      |
|              \             |                    \                     |
|             [Routine]   [child Session]        [Execution Node]       |
|                                                                       |
+-----------------------------------------------------------------------+
| transient timeline / evidence tray                voice composer      |
+-----------------------------------------------------------------------+
                        inspector overlay ->
```

- The canvas remains visible and is never replaced by another page.
- Search, command palette, evidence, confirmation, Session detail, settings,
  and connection management open as bounded sheets, trays, or inspectors.
- Full-screen is a presentation option, not a special authority mode.
- Escape closes the top transient layer; it never interrupts or stops work.
- The current focus and observation coverage are always visible.
- A user can return to the full Swarm view with one keyboard, pointer, touch,
  or voice action.

Mobile uses the same cockpit state with a compact canvas and bottom sheets.
Voice, attention items, and the focused resource take visual priority. Mobile
does not reproduce every desktop panel simultaneously.

## Swarm Canvas

`Swarm Canvas` is the product name for the infinite topology visualization.
It is a projection, not a workflow builder, scheduler, Factory, Fleet, or
second orchestration graph.

### Semantic levels

The canvas uses semantic zoom rather than drawing every object at every scale:

| Level    | Visible by default                                                                                       | Purpose                    |
| -------- | -------------------------------------------------------------------------------------------------------- | -------------------------- |
| overview | Control/Execution Nodes, Projects, global queues, health and attention clusters                          | understand the whole Swarm |
| Project  | Workspaces, Project Agents, Routines, capacity, blocked work, active Session clusters                    | understand one team        |
| Session  | exact Agent Sessions, parent/child relations, activations, workers, Connections and pending interactions | inspect coordination       |
| evidence | selected turn, tool/effect/provider attempt, receipt and causal timeline                                 | debug one exact outcome    |

Zoom changes detail, never authority. Aggregates expose counts and the watermark
used to derive them. Expanding a cluster requests bounded detail for that exact
scope.

### Scene model

The shared client scene is derived from authorized Node snapshots and
authoritative observation records. It uses canonical resources only:

```ts
type SwarmSceneNodeKind =
  | "control-node"
  | "execution-node"
  | "project"
  | "workspace"
  | "agent"
  | "agent-session"
  | "routine"
  | "activation"
  | "worker"
  | "connection"
  | "attention-cluster";

interface SwarmSceneNode {
  readonly sceneNodeId: string;
  readonly kind: SwarmSceneNodeKind;
  readonly resourceId: string | null;
  readonly projectId: string | null;
  readonly parentSceneNodeId: string | null;
  readonly label: string;
  readonly lifecycle: string;
  readonly health: "healthy" | "degraded" | "blocked" | "unknown";
  readonly attention: "none" | "info" | "action" | "critical";
  readonly resourceRevision: number | null;
  readonly clusterCount: number;
  readonly stale: boolean;
}

type SwarmSceneEdgeKind =
  | "contains"
  | "parent-session"
  | "scheduled-by"
  | "activated-as"
  | "assigned-to"
  | "uses-connection"
  | "waiting-on"
  | "message";

interface SwarmSceneEdge {
  readonly sceneEdgeId: string;
  readonly kind: SwarmSceneEdgeKind;
  readonly fromSceneNodeId: string;
  readonly toSceneNodeId: string;
  readonly state: "active" | "historical" | "blocked" | "unknown";
  readonly sourceRevision: number | null;
}
```

These are internal client projection types, not durable aggregates. Geometry,
camera state, animation phase, and display labels are not written back to Node.
Stable scene IDs derive from typed resource IDs, never display labels or array
positions. A cluster has no mutation target; the user must expand or resolve it
to an explicit authorized target set.

### Focus contract

Pointer, keyboard, touch, search, deep link, or speech can update one local
focus value:

```ts
interface ClientFocus {
  readonly scope:
    | "swarm"
    | "node"
    | "project"
    | "workspace"
    | "agent"
    | "session"
    | "routine"
    | "activation"
    | "worker"
    | "connection";
  readonly targetId: string | null;
  readonly projectId: string | null;
  readonly source:
    "pointer" | "keyboard" | "touch" | "search" | "link" | "voice";
  readonly selectedAt: string;
}
```

`ClientFocus` is a convenience hint. Before any status request or mutation, the
client resolves it into the exact operation input, checks the displayed
resource revision, and shows the resulting exact targets. Phrases such as
“this Project” or “stop this Agent” cannot be sent as ambiguous mutation
targets. If focus is stale, clustered, hidden by policy, or changed during the
turn, the action fails closed and asks the user to select again.

### 2D first, 3D optional

The first implementation is 2D. It provides pan, zoom, fit-to-focus, semantic
clustering, minimap, keyboard traversal, search, and deterministic focus. It
starts with the existing platform primitives; no graph dependency is admitted
by this documentation change.

A 3D renderer may be added behind `SwarmSceneRenderer` only after it proves:

- identical scene and focus semantics;
- a non-3D accessible representation for every resource and edge;
- no worse snapshot, input, memory, battery, and update budgets than the
  accepted 2D target on supported hardware;
- reduced-motion and motion-sickness behavior;
- deterministic focus and hit testing under automated fixtures;
- instant fallback to 2D without reconnecting or changing operation state.

3D is never the only way to inspect, select, confirm, or recover work.

## Live data path

Clients never subscribe to workers, provider sockets, Pi streams, or individual
Agent processes. They open one aggregate authorized subscription to the
Control Node:

```text
Node snapshot + signed cursor
        -> @maiaos/sdk observation subscription
        -> Effect bounded queue
        -> pure client-core scene/timeline projection
        -> per-frame coalesced React view state
        -> 2D/optional 3D renderer
```

The initial request uses `snapshot-then-events`, `includeContent: false`, and
only the authorized domains and Project IDs needed by the current view. Detail
content is a separate explicit inspector request. One subscription may cover
many Projects and Sessions. Selecting a node does not open another worker
stream.

The client projection must:

- apply records only after schema validation;
- preserve per-partition and per-owner order without inventing global order;
- coalesce repeated visual updates before the next render frame;
- retain the focused resource while it remains authorized and present;
- expose `complete`, `degraded`, `stale`, `offline`, and `reset-required`
  coverage visibly;
- stop applying deltas after a cursor gap, epoch change, policy change, or
  projection invariant failure;
- request a fresh bounded snapshot instead of guessing missing state;
- keep SDK ingestion outside React render and never render once per raw record;
- cancel subscriptions and native resources through Scope when the Node or
  authenticated profile changes.

Diagnostic loss can reduce animation detail but must surface an explicit gap.
Authoritative loss freezes affected lifecycle presentation until resnapshot.
The last green frame never remains falsely “live.”

## Voice-first interaction

### Current interim slice

The current source implementation provides one shared responsive Expo voice
cockpit rather than a second Desktop renderer. It exposes one bounded in-memory
transcript, a secondary text composer, a bottom-centered microphone and
spoken-feedback dock, explicit voice status, and a trusted confirmation dialog
that displays the exact bounded proposed text. Compact portrait layouts stack
controls without horizontal overflow; phone landscape and Desktop reuse the
same rendering with wider composition. The authoritative Workspace strip also
opens an accessible modal switcher over the exact server-reported Project and
repository members.

Desktop Rust mints a 60-second Vercel AI Gateway client token from a native-only
environment credential; the renderer lazy-loads GPT Realtime and receives only
the protocol-generated `maia` tool. Audio capture is owned by a narrow Effect
platform adapter and both audio and transcripts remain non-durable. The header
reads one bounded `node.status` snapshot through the public SDK and a dedicated
Tauri command on the reserved control endpoint. It does not poll, supervise, or
infer health; ordinary browsers and native mobile currently report realtime,
Node, and Workspace capabilities unavailable.

Maia Node now owns bounded voice tool execution plus the preview, proof,
reconciliation, and receipt contracts for the selected existing Pi session.
The client transports model calls and stages exact Node results but gains no
mutation authority. Final external Pi dispatch remains intentionally
release-disabled, so confirmation truthfully stays review-only and cannot prove
delivery or a durable Administrator Session. Mobile still uses unavailable
audio and transport adapters pending its separate pairing and native
qualification slice. The behavior below remains the full product target.

Text is the default composer in every supported Session kind; optional voice is
a peer command input, not a parallel authority system. Desktop and mobile attach
voice to the exact selected global, Workspace/Project coordinator, worker or
ordinary Session. Voice in a worker chat must not create another chat or wake an
Administrator coordinator. The realtime model receives the bounded action-routed
tool projected for that Session's grants; it never gets a generic executor.

R7 in the [roadmap](../../ROADMAP.md#portfolio-voice-contract) freezes the exact
binding and compatible tool changes before implementation. Opening a chat starts
no microphone. Text and voice share send/control operations, per-turn idempotency,
message ordering and history; their transports may differ. Same key plus identical
actor/Session/normalized payload replays one receipt; different payload conflicts
without another send. Corrections after submission are new explicit instructions.
Keep one capture target per client, stop or explicitly rebind on Session switch,
and reject late callbacks to obsolete targets. Unsubmitted typed/dictated drafts
stay in target-bound client memory, not Node history, logs, disk or downstream
worker/evaluator exports. Renderer crash may lose them and must disclose that;
recover submitted history/receipts instead of secretly persisting drafts.
Do not disable text because audio permission or a voice provider is unavailable.
Only deliberately submitted messages/normalized operations use Session retention;
partial dictation and passive transcripts are not silently added to history.
Speech-provider processing remains separately governed by voice data consent.
See [PF-18](./portfolio-user-stories.md#pf-18--text-by-default-voice-in-every-conversation)
and [DF-18](./portfolio-dogfood.md#df-18--text-default-and-same-session-voice-parity).

The cockpit exposes four visible voice states:

1. `idle` — microphone closed;
2. `listening` — explicit user-initiated capture;
3. `thinking` — transcript/intent bound to the exact selected Session or authorized read scope;
4. `speaking` or `confirmation-required` — response playback or trusted UI
   ceremony.

Focus is included as a typed, exact hint with the current visible revision and
coverage state. An explicitly addressed authorized coordinator may propose work
in another Project or Session, but neither the model nor client silently broadens
or changes the target. Direct worker conversation does not require such routing.

Voice-first does not mean always recording. V1 defaults to push-to-talk or an
explicit foreground conversation. Raw audio is not retained. Transcript
persistence remains opt-in. Background recording is disabled by default
because it changes OS permissions, battery usage, notification behavior, and
privacy expectations.

The authenticated client, not the voice model, completes confirmation. A
spoken “yes” may request the confirmation screen but cannot consume its
device-bound proof. The UI displays operation, normalized input, exact target
set, revision, risk, expiry, and expected effect before the trusted gesture.

## Desktop contract

Desktop is macOS-first and the first graphical delivery target.

- One local Tauri window hosts only repository-built Expo web assets.
- The normal workspace is full-screen capable and uses one cockpit route.
- Tauri owns windowing and reviewed native capability adapters only.
- The renderer never receives Node bearer credentials, descriptors, filesystem
  scope, shell authority, or ambient Tauri commands.
- The current read-only status adapter admits only `node.status`, uses the
  reserved control endpoint, and returns one bounded SDK-validated snapshot.
- The existing terminal bridge remains separately allowlisted; Swarm Canvas
  cannot inherit its native authority.
- Remote Node access uses the SDK's authenticated remote transport, not a new
  renderer-specific socket.
- Desktop close detaches client resources; it does not stop Node, Swarm,
  Sessions, voice work owned elsewhere, or background workers.

Desktop may eventually create or pair a Node through the separately specified
bootstrap port. That journey does not turn the renderer into a supervisor or
Node.

## Mobile contract

Mobile is the same `apps/client` application compiled for iOS and Android. It
is not a notification-only companion, but its first qualified surface is
intentionally smaller than Desktop:

- connect or pair to one exact Node profile;
- type in every supported conversation and optionally start, resume, and stop an
  authenticated voice attachment for that exact Session;
- view Swarm health, attention, active Projects, and a clustered 2D canvas;
- focus one Project, Workspace, Agent Session, Routine, activation, worker, or
  Node;
- inspect a bounded live causal timeline and receipt;
- answer an interaction or complete a trusted confirmation;
- receive a redacted notification that opens the exact cockpit focus.

The mobile runtime uses an Expo development build from the first native slice.
Expo Go may render inert fixtures during design exploration, but it is not
accepted evidence for audio, push, deep links, secure storage, background
behavior, WebRTC, or release packaging.

Local builds remain supported; EAS is optional infrastructure, not a runtime
dependency or authority. Native credentials and signing material are never
stored in the repository. iOS physical-device qualification lands first, then
Android parity from the same source and contract.

Mobile background behavior is conservative:

- OS suspension means disconnected, not “healthy in background”;
- push is a wake-up hint, not delivery or operation evidence;
- a notification never confirms or performs a consequential operation;
- reconnect uses a signed cursor and resnapshot on expiry or gap;
- continuous microphone/background recording is not part of v1;
- no client timer is a durable Routine or scheduler.

## Platform ports

Framework and native APIs terminate at narrow ports. Planned ports are:

| Port                  | Desktop implementation                              | Mobile implementation                         |
| --------------------- | --------------------------------------------------- | --------------------------------------------- |
| `NodeClientTransport` | reviewed Tauri local IPC or SDK WSS                 | SDK WSS/HTTP                                  |
| `VoiceTransport`      | WebRTC/audio adapter in trusted desktop composition | Expo-native audio/WebRTC adapter              |
| `ClientSecretStore`   | macOS Keychain adapter outside renderer             | Keychain/Keystore-backed native adapter       |
| `NotificationPort`    | optional native desktop notification adapter        | APNs/FCM-compatible Expo notification adapter |
| `DeepLinkPort`        | Tauri single-instance URL handler                   | Expo linking adapter                          |
| `SwarmSceneRenderer`  | 2D desktop renderer; optional qualified 3D          | clustered 2D native renderer                  |
| `HapticsPort`         | unavailable                                         | optional native feedback only                 |

No feature imports Tauri or Expo native modules directly. Platform composition
provides the port implementation; client-core and feature policy decide what
the capability means.

## Effect and React ownership

Effect owns resourceful client boundaries:

- authenticated Node connection lifecycle;
- snapshot and observation subscriptions;
- bounded queues, cancellation, reconnect, timeout, and retry;
- voice transport lifecycle and interruption;
- secure-store, notification, and deep-link port calls;
- typed failures and redacted client diagnostics.

Pure reducers own scene projection, focus, camera constraints, clustering,
layout hints, inspector state, and operation-preview presentation. React owns
composition and rendering only. The render loop never becomes an Effect stream
consumer per record, and Effect is not added to geometry hot paths.

## Performance and scale budgets

The canvas is a bounded visualization of an unbounded durable history. Node and
SDK pagination/cursors remain the scale boundary.

| Budget                                     |                                            Desktop target |                  Mobile target |
| ------------------------------------------ | --------------------------------------------------------: | -----------------------------: |
| logical scene nodes retained               |                                                    10,000 |                          2,500 |
| logical scene edges retained               |                                                    25,000 |                          5,000 |
| primitives rendered after level-of-detail  |                                 2,000 nodes / 4,000 edges |        500 nodes / 1,000 edges |
| steady interaction frame rate              | 60 fps at 1,000 rendered nodes; never below 30 fps at cap |                  30 fps at cap |
| pointer/touch/keyboard focus response p95  |                                              under 100 ms |                   under 150 ms |
| committed observation to visible state p95 |              under 250 ms on a healthy local/tailnet link | under 500 ms on a healthy link |
| client scene queue                         |           1,024 records or 4 MiB, whichever arrives first |           512 records or 2 MiB |
| retained detailed timeline                 |                         1,000 items for the focused scope |                      250 items |

Exceeding a logical limit clusters or pages data; it never silently drops an
authoritative focused resource. Queue saturation marks coverage degraded and
resnapshots. Subscriber count does not change worker emissions. Measurements
must use synthetic 1x, 2x, and failure-scale fixtures plus a real Node feed. The
[DF-20 portfolio workload](./portfolio-dogfood.md#df-20--dozens-of-workspaces-single-interface-scale)
adds 24 Workspaces, 96 Projects, 1,000 retained Sessions and 24 bounded concurrent
activations, with a separate 2x case. Those are qualification targets, not shipped
capacity or permission to start paid workers. Idle Projects add no coordinator
model loop or worker stream; retrieve authorized detail only on demand.

[DF-28](./portfolio-dogfood.md#df-28--independent-ui-lifetimes-and-multi-client-performance)
adds paired healthy/noisy-client measurements and per-client/principal/global
admission limits. Its 1/2/8-client and overload fixtures retain these absolute
latency bounds and add a 10% matched-baseline p95 degradation ceiling. This is a
qualification requirement, not observed capacity or a promise of no physical
contention. One stalled, flooding or crashing UI must not backpressure workers or
other clients; gaps/reset and overload refusal are explicit.

The 3D renderer cannot raise these ingestion limits or cause Node to send a
different truth model. Battery, thermal, memory, and GPU evidence is mandatory
on physical mobile hardware before 3D is enabled there.

## Accessibility and alternative representations

The canvas always has a synchronized non-spatial representation:

- searchable hierarchical resource list;
- keyboard and switch-control traversal;
- screen-reader labels with type, lifecycle, health, attention, and relation;
- reduced-motion mode with no required animation;
- high-contrast and color-independent health states;
- focus-visible and minimum touch-target rules;
- text timeline and receipt view for every visual transition.

Spatial position or color is never the only evidence. Voice responses identify
the exact resource label and type; ambiguous duplicate labels require the
Project and short stable identifier.

## Security and privacy

- Long-lived Node and provider credentials never enter Expo props, React state,
  browser storage, URLs, deep links, logs, canvas labels, or notification text.
- Client telemetry contains bounded UI state, durations, counts, saturation,
  and renderer measurements only; it excludes prompts, transcripts, terminal
  output, resource content, credentials, endpoints, and stable resource IDs.
- `includeContent` defaults to false and requires an authorized inspector
  request.
- Deep links carry a bounded opaque focus reference, not credentials or raw
  content.
- Notifications contain a generic redacted summary by default.
- Screenshots, screen recording, clipboard, and OS accessibility are explicit
  data-exposure surfaces; sensitive inspectors may apply platform protection
  after a dedicated threat review, without promising absolute prevention.
- Cached server projections are rebuildable. V1 persists layout/preferences
  only; persistent offline domain data requires encryption, retention, delete,
  and device-revocation contracts before admission.

## Failure and recovery states

The cockpit renders these states explicitly and never replaces one with stale
success:

| State              | Required behavior                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------ |
| connecting         | show target Node identity; no inferred health                                              |
| live-complete      | display current watermark and last heartbeat                                               |
| live-degraded      | preserve visible data, mark affected scope, disable unsafe shortcuts                       |
| stale              | show elapsed staleness and reconnect action                                                |
| offline            | retain only policy-permitted projection; mutations unavailable                             |
| reset-required     | freeze affected projection, fetch a new snapshot, preserve local focus only if still valid |
| policy-revoked     | remove hidden data and close affected inspectors/subscriptions immediately                 |
| outcome-unknown    | fence the exact operation until receipt reconciliation                                     |
| Node epoch changed | discard incompatible cursors and resnapshot                                                |

A renderer crash or restart must not change Node lifecycle. A voice transport
failure does not imply the attached durable Session stopped. An app update cannot
load a JavaScript bundle whose declared native runtime is incompatible.

## Target source layout

This is a direction for implementation, not a request to create empty folders:

```text
apps/client/src/
  app/
    index.tsx                         # one cockpit composition route
  features/
    cockpit/                          # responsive shell and overlay policy
    swarm-canvas/                     # pure scene model + platform renderers
    voice/                            # voice UI and confirmation presentation
    observability/                    # coverage, timeline, evidence inspectors
    connections/                      # bounded profile/pairing presentation
  platform/
    browser/                          # Tauri-hosted renderer adapters only
    native/                           # Expo iOS/Android adapters
  ui/                                 # existing universal design system

packages/client-core/src/
  observation/                        # Effect subscription and bounded view store
  voice/                              # transport-neutral voice use cases
  connection/                         # explicit Node profiles and reconnect policy

apps/desktop/src-tauri/
  src/                                # allowlisted native desktop adapters only
  capabilities/                       # default-deny capability manifests
```

Existing `workspace` and `terminal` candidates migrate by vertical slice; they
are not rewritten wholesale. A new directory appears only with its first real
tested behavior.

## Delivery plan

### Slice C0: contracts and fixtures

- Add closed client-facing observation fixture profiles for overview, Project,
  Session, gap, policy revocation, Node epoch reset, and outcome unknown.
- Define the pure scene/focus reducers in client-core or the owning client
  feature without a renderer dependency.
- Prove the same snapshot plus records yields the same scene on web and native
  JavaScript runtimes.

### Slice D1: desktop read-only cockpit

- Replace fixture-only overview with authenticated aggregate Node snapshot and
  observation subscription.
- Render full-screen 2D overview, semantic zoom, focus, search, coverage, and a
  bounded causal timeline.
- Keep all operation mutations disabled until the next slice.
- Verify the local Tauri origin/bridge boundary and remote SDK transport.

### Slice D2: desktop voice and safe control

- Provide default text input and optional same-target voice in every admitted
  global, Workspace/Project coordinator, worker and ordinary Session.
- Implement explicit listening, interruption, playback, target pinning, cross-mode
  send deduplication and reconnect; do not require an Administrator hop.
- Project read/status operations, preview, trusted confirmation, receipt, and
  outcome-unknown reconciliation through generated contracts.
- Add exact Project/Session drill-down and interaction handling.

### Slice D3: desktop qualification

- Prove accessibility, scale budgets, long-running reconnect, cursor reset,
  policy revocation, renderer crash isolation, Node restart, voice failure,
  and slow-client isolation.
- Qualify packaging, signing, notarization, updates, rollback, locked dependency
  audit, SBOM/notices, and clean-machine install.
- Desktop becomes complete before mobile is called product parity.

### Slice M1: iOS native client

- Create an Expo development build from `apps/client`; do not use Expo Go as a
  gate.
- Compose secure storage, Node transport, deep link, audio, voice, and
  notification ports.
- Deliver voice, attention list, clustered 2D canvas, focus, timeline,
  confirmation, and receipt journeys on a physical device.

### Slice M2: Android parity

- Compose the same ports with Android permission, foreground-service,
  notification, audio-route, back-button, and lifecycle behavior.
- Pass the shared contract fixtures and physical-device interruption/reconnect
  suite.

### Slice C3: optional 3D experiment

- Benchmark renderer candidates against the closed scene port and budgets.
- Admit at most one implementation after dependency, accessibility, power,
  fallback, security, and release review.
- Keep 2D the default until user evidence demonstrates a material advantage.

## Verification matrix

| Evidence                                             | shared Expo    | Tauri/macOS     | iOS            | Android        |
| ---------------------------------------------------- | -------------- | --------------- | -------------- | -------------- |
| pure scene/focus fixtures                            | required       | inherited       | inherited      | inherited      |
| SDK snapshot/stream/gap fixtures                     | required       | required        | required       | required       |
| voice state and confirmation fixtures                | required       | required        | required       | required       |
| headless accessibility and exported-renderer journey | required       | supporting only | not applicable | not applicable |
| real native composition                              | not sufficient | required        | required       | required       |
| physical microphone/audio route/interruption         | not sufficient | required        | required       | required       |
| notifications/deep links                             | not sufficient | if enabled      | required       | required       |
| scale/frame/memory/power evidence                    | required       | required        | required       | required       |
| signing/install/update/rollback                      | not sufficient | required        | required       | required       |

Browser tests prove the shared renderer only. Expo Go proves only compatible
JavaScript presentation. Neither is evidence for Tauri lifecycle, native
permissions, mobile audio, secure storage, notification delivery, packaging,
or release qualification.

## Acceptance criteria

Desktop is ready when an operator can, from one full-screen cockpit:

1. connect to an exact Node and see honest coverage;
2. view and navigate the complete authorized Swarm through a bounded 2D canvas;
3. focus an exact Project, Workspace, Session, Routine, activation, worker, or
   Node;
4. type by default or speak to the exact selected coordinator/worker/ordinary
   Session, and continue in text if voice is unavailable;
5. inspect evidence and complete a trusted confirmation without leaving the
   cockpit;
6. survive gaps, reconnect, policy changes, renderer restart, Node restart, and
   outcome-unknown operations without inventing state;
7. meet accessibility, scale, security, packaging, and recovery gates.

Mobile is ready when the same contracts pass on physical iOS and Android
devices and the user can complete the text/voice, attention, focus, evidence,
confirmation, receipt, notification, and reconnect journeys without a desktop
or browser.

## Explicit non-goals

- no standalone web control application;
- no route-heavy dashboard or workflow builder;
- no second desktop harness or Swarm runtime;
- no per-Agent websocket or direct worker/provider subscription;
- no permanent microphone capture or raw-audio retention by default;
- no client-owned Routine, scheduler, health inference, or durable Session;
- no generic Tauri or Expo native bridge;
- no 3D-only operation, confirmation, or recovery path;
- no Expo Go release evidence;
- no new visualization dependency before a measured admission decision.
