# `@maiaos/client` rules

Follow the root [AGENTS.md](../../AGENTS.md) and the
[source organization contract](../../docs/contributing/source-organization.mdx). This package
is the universal Expo product renderer: a rebuildable projection of Maia Node,
never a second authority. Read the [client README](./README.md), the
[client architecture](https://maia-os.vllnt.com/en/docs/clients/architecture) and the
[decision log](https://maia-os.vllnt.com/en/docs/decisions) before changing its scope.

## Ownership boundary

- Use public `@maiaos/sdk` entry points for node-facing behavior. Never open node
  IPC, descriptors, credentials, SQLite, Git, PTYs, agent runtimes, or Tauri
  commands from a feature or route.
- Keep domain and protocol truth in their owning packages. Client state may own
  selection, focus, pane geometry, drafts, optimistic display, bounded caches,
  and other presentation concerns only.
- Keep shared UI free of Tauri APIs, Expo native-module implementations, Node
  built-ins, remote-provider SDKs, and host filesystem assumptions.
- Platform capabilities implement explicit ports at a `platform/` edge. A
  feature consumes the port; it does not detect platforms throughout its
  component tree.
- Fixture data is visibly synthetic, bounded, inert, and authority-free. It
  must not become a fallback when authentication, transport, or projection
  state is missing.

## Predictable source shape

Create only folders needed by real behavior, using this direction:

```text
src/
├── app/                         # Expo Router routes and composition only
├── features/<bounded-context>/  # UI, presentation policy, and colocated tests
├── platform/
│   ├── browser/                 # browser implementations of client ports
│   ├── native/                  # iOS/Android implementations of client ports
│   └── <port>.{ts,web.ts}       # paired adapters when Expo resolution owns selection
├── ui/
│   ├── theme/
│   │   ├── tamagui.config.ts    # sole theme/token/font/responsive design authority
│   │   ├── tokens.ts            # React Native-free color and spacing data, mapped from @vllnt/ui-core
│   │   └── design-system-provider.tsx # universal Tamagui provider composition
│   ├── atoms/                   # indivisible accessible controls with no product policy
│   ├── molecules/               # proven compositions reused by multiple contexts
│   └── hooks/                   # cross-feature presentation hooks only
└── testing/                     # package-wide test harness only when shared
```

- Name contexts with product terms such as `workspace`, `session`, `terminal`,
  `approval`, or `project-navigation`; do not group files only by declaration
  kind.
- Keep `src/app` dependency-light. Routes select a feature and compose its
  providers; they do not implement transport, state machines, data mapping, or
  large view trees.
- Colocate a private type, fixture, policy, hook, reducer, and unit test with
  the feature that owns it. Do not add new root-level `models`, `hooks`,
  `services`, `helpers`, `utils`, `types`, or `constants` dumping grounds.
- `src/ui` accepts only feature-neutral primitives with a current consumer. A
  workspace-only tab, pane, terminal, or inspector stays in `features/workspace`.
- Do not create a generic `components/` tree. Put product-agnostic design-system
  atoms and proven molecules in `src/ui`; put an organism or screen section
  beside the feature that owns its data and transitions. A template or page
  belongs in `src/app` only when it is route composition rather than feature
  behavior.
- Atomic levels describe composition, not directories that must exist. Add a
  molecule only after at least two real consumers need the same atom composition;
  keep one-off compositions feature-local and never create empty atomic layers.
- Prefer semantic filenames that state the owned surface or operation:
  `pane-layout.tsx`, `pane-layout.model.ts`, `terminal-surface.tsx`, and
  `terminal-surface.test.ts` are clearer than `components.tsx` or `helpers.ts`.
- Split a module when it owns separate lifecycle, trust, presentation, or test
  reasons to change. Do not create ceremonial `contract`, `service`, or
  `controller` files for a two-function feature.
- Every touched context must finish at least as coherent as it started. New
  behavior may not enlarge a known multi-responsibility prototype module when
  it has an obvious owned seam that can be extracted with focused tests.

## Universal client logic and hooks

- The Expo client is the single renderer for the Tauri-hosted local web export,
  native iOS, and native Android. An ordinary browser is a headless development
  and test surface, not a standalone product client. Put selection, pane
  geometry, command registration, bounded cache policy, and other portable
  client decisions in the owning feature as pure models or reducers so every
  supported form factor consumes the same behavior.
- A hook stays beside its feature when it coordinates feature state or a feature
  lifecycle. `src/ui/hooks` is reserved for product-agnostic presentation hooks
  with a current consumer and no feature semantics; it must not become a
  centralized business-logic, networking, or lifecycle bucket.
- Host APIs, global keyboard listeners, storage implementations, deep links,
  notifications, and device capabilities live at `src/platform`. Expose one
  narrow interface to the feature and use Expo platform resolution or explicit
  composition to select the implementation; do not scatter `Platform.OS`,
  `window`, or Tauri detection through UI components.
- Every route loads `src/platform/index.ts` at startup, so it exports only the
  ports a mounted feature uses. The live-terminal client adapter stays out of
  it until the terminal is mounted.
- Client-side business behavior never moves into a platform adapter merely to
  share it. Platform adapters translate capabilities; feature models decide how
  portable presentation state changes.
- Keep hooks bounded and cancellable. A hook that subscribes, schedules, retries,
  caches, or streams must declare cleanup and ownership; use Effect at the real
  SDK/resource boundary and ordinary React hooks only for React presentation
  synchronization.

## Atomic design-system contract

- `@tamagui/core` and `src/ui/theme/tamagui.config.ts` are the mandatory and sole
  design-system foundation. Do not add the `tamagui` umbrella package,
  `@tamagui/config`, a compiler, a Vite integration, another styling library,
  or a second theme/token object without a fresh dependency-admission decision.
  `@vllnt/ui-core` supplies the shared color and spacing values; only
  `ui/theme/tokens.ts` imports it and maps them onto Maia's role names.
- Use Tamagui themes, tokens, media, `styled`, and typed variants for visual
  primitives. Effect services, lifecycle transition tables, reducers,
  registries, durable formats, and terminal contracts must not import Tamagui.
- Tokens are semantic and platform-neutral. Components consume tokens rather
  than introducing raw color, spacing, typography, radius, motion, elevation,
  focus, or disabled-state values unless a measured platform limitation is
  recorded beside the exception.
- An atom owns accessibility, focus, pressed, disabled, touch-target, and
  contrast behavior for one primitive control. Feature code supplies meaning
  and actions; atoms never import workspace models, SDK clients, or fixtures.
- A molecule composes atoms without acquiring product authority. Organisms such
  as navigation, command launchers, terminal panes, inspectors, and approval
  surfaces remain feature-owned even when they consume design-system atoms.
- Prefer composition props and semantic variants over copied styles. Do not add
  a universal component with dozens of boolean props; split it when interaction,
  layout, or accessibility contracts diverge.
- Every new reusable atom or molecule needs at least one real consumer, typed
  props, keyboard/touch/screen-reader behavior where applicable, light/dark token
  coverage, and a focused test at the lowest useful boundary. Reuse must not add
  a package, runtime dependency, or render-time abstraction without measured
  value.
- React Native `Pressable` remains the universal semantic event boundary for
  pointer, keyboard, focus, disabled, and native accessibility behavior. Reuse
  the Tamagui-backed `InteractiveFrame`, `Button`, or `IconButton`; do not
  recreate role/ARIA-only web buttons or nest an action inside another action.
- A feature-local `StyleSheet` or web style object is permitted only for
  measured renderer geometry or a proven hot path that Tamagui cannot express
  without a regression. It must consume semantic theme/token values, contain
  no independent palette or component variants, document the implementation
  reason beside the exception, and remain outside the reusable design system.
- No client source imports `react-dom`; it is only an Expo web framework peer.
  Admit a direct import only for a measured web hot path inside one
  feature-owned `.web` adapter, and update the design-system architecture test
  with it. Never spread it into shared atoms, native code, feature models, or
  ordinary rendering.

### Extension recipes

- Theme or token: add the semantic key once to both themes in `ui/theme/tokens.ts`
  (color roles, spacing) or to the typed token category in `tamagui.config.ts`.
  A generic role belongs in vllnt/ui: map it in `sharedColors`, or keep it in
  `pendingUpstream` until vllnt/ui ships it; only Maia-only roles go in `maia`.
  Then consume the `$token` from a Tamagui primitive,
  and prove light/dark plus native/web behavior. Never add a feature palette.
- Atom: add one product-neutral control in `src/ui/atoms`, compose it from
  `@tamagui/core` visuals plus the shared React Native interaction boundary,
  give it a real consumer, and test focus, activation, disabled state, and
  accessibility projection.
- Tab or pane behavior: no pane model is mounted or planned
  ([UI target](https://maia-os.vllnt.com/en/docs/clients/ui)). A future one starts from a
  declarative bounded model and pure reducer, adds an Effect lifecycle
  transition only for a real competing interaction lifecycle, then connects a
  small feature-owned view and deterministic tests.
- Terminal adapter: implement the typed Effect-backed terminal client port at
  the platform/SDK edge. Do not import it into design primitives, bypass the
  observer/controller lease and receipt rules, or replace unavailable authority
  with a fixture or ambient process bridge.
- Terminal renderer: keep the DOM/native emulator behind a feature-owned
  platform adapter, feed its visual options from the active Tamagui theme, and
  enforce `features/terminal/limits/renderer-policy.ts`. Only active pane tabs mount
  renderers; hidden tabs detach rendering without closing the node terminal.
  Recreate an over-limit renderer from a bounded authoritative snapshot rather
  than retaining unbounded client history or silently discarding node output.

## UI and state rules

- Build accessible React Native components first; `.web`, `.native`, `.ios`,
  and `.android` variants are allowed only for a real platform boundary.
- Keep navigation, tabs, panes, inspector visibility, and other presentation
  transitions deterministic and unit-testable. Bound pane count, tab count,
  input length, retained events, rendered history, and every client queue.
- The URL is where a person is: each page is an expo-router route
  (`src/app/**/index.tsx`, which only re-exports a feature page), and search,
  filter and page live in its query (`?q=&state=&page=`). Pages share the one
  cockpit above the routes and render inside the one `AppShell`; overlays
  (launcher, sheets, confirmations) stay bounded overlays, not routes. The
  Swarm Canvas is a rebuildable projection and never a workflow graph or
  authority source.
- Model an interaction lifecycle with meaningful guarded states, such as the
  terminal session's connection and controller lifecycle, as a typed transition
  table in which an unlisted event leaves the state unchanged, and keep its
  state in an Effect `Ref` or `SubscriptionRef`; do not import XState. Keep
  pure layout-tree transformations as synchronous domain logic rather than
  hiding them in lifecycle transitions.
- Run Effect programs from hooks, handlers and vendor callbacks only through
  the runtime bridge in `src/platform/runtime`; draw identifiers from its
  `IdGenerator`, never from `crypto.randomUUID` or a module counter.
- Use Effect at real SDK, cache, subscription, stream, cancellation, retry,
  timeout, and scoped-resource boundaries. Do not add Effect to a pure render
  hot path or wrap deterministic presentation transforms ceremonially.
- A terminal component renders a node-owned terminal projection. It never
  starts a process, invents PTY ownership, or converts missing cursor/control
  state into an interactive success claim.
- Use semantic design tokens and shared primitives before introducing one-off
  color, spacing, typography, focus, or interaction behavior.
- Preserve keyboard, pointer, touch, reduced-motion, contrast, screen-reader,
  loading, empty, error, offline, stale, and denied states as applicable.
- Presentation telemetry is bounded metadata only: named UI states, durations,
  counts, budget measurements, and saturation outcomes. Never log prompts,
  drafts, terminal output, projected user content, credentials, endpoints, or
  stable user, workspace, session, and terminal identifiers; telemetry cannot
  substitute for a visible and accessible state.
- Virtualize long histories and file lists. Measure exported-browser request,
  byte, heap, interaction, and paint budgets when changing the initial shell or
  a hot scrolling surface.

## Proof floor

- Colocate pure presentation-model and policy tests with their feature.
- Keep `e2e/` for bounded user journeys against the real exported web artifact;
  do not duplicate reducer cases there.
- Run package lint, typecheck, unit tests, and export after structural changes.
  Renderer, accessibility, keyboard, screenshot, and browser-console checks
  are mandatory and headless by default, including desktop checks when the
  shared renderer or desktop journey changes. Opening, focusing, or restoring
  a real browser, Tauri, or native window requires explicit user authorization
  and must never steal focus.
- Treat browser success as renderer evidence only. It is not Tauri lifecycle,
  native capability, node connection, mobile-device, or release evidence.
