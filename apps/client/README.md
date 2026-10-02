# Maia client (`@maiaos/client`)

The shared Expo application for Maia OS: one React Native codebase that renders
Maia Node state for the Tauri desktop app today and native iOS and Android
builds later, so people can follow and steer their AI coding agents by text or
voice.

> **Status:** source candidate, not release-qualified. Desktop comes first;
> mobile follows from the same features. The Expo web export is local Tauri
> content and a headless test artifact, not a standalone web application.

The client is a projection: React components render, and Effect services in
[`@maiaos/client-core`](../../packages/client-core/README.md) reach Maia Node
through [`@maiaos/sdk`](../../packages/sdk/README.md) and explicit platform
transports. It never owns Node authority, runtime supervision, provider APIs,
credentials or durable state.

## Run it

From the repository root:

```sh
pnpm --filter @maiaos/client dev    # Expo web development server
pnpm dev:desktop                    # the same client inside the Desktop shell
pnpm test:e2e:client                # rebuild the export and run Playwright
```

A running Node is needed for live data; see the
[quick start](../../README.md#quick-start).

## Key concepts

- **Truthful states.** Unavailable platforms, offline Nodes, missing Gateway
  configuration and denied microphones show explicit, distinct states; nothing
  falls back to sample data or a fake send.
- **Preview, then confirm.** A managed text request targets an exact idle
  Session, shows the Node's preview and runs only after explicit confirmation.
  Uncertain outcomes stay visible until reconciled through `receipt.get`.
- **Scope from the Node.** The active Workspace scope, voice prompt and voice
  tool come from Maia Node; replacing the scope clears the visible voice
  projection.
- **Voice is optional.** Text is the default. Voice uses GPT Realtime through
  Vercel AI Gateway with a short-lived token minted by the Desktop process; the
  microphone starts off.
- **Platform edges.** SDK and Tauri imports live only in
  [`src/platform/desktop`](./src/platform/desktop/README.md); native mobile
  adapters fail closed until their capabilities are qualified. Long-lived
  credentials never enter the renderer.

## Status and direction

Mounted today: a point-in-time Node status, the active Workspace scope, a
text and voice request surface with explicit confirmation, read-only
Workspace, Project and Session browsing, record-only question answers, a
labelled local Automations demo with no Node effect, and the Work cockpit:
an overview grouping Sessions into Needs attention, Active & queued and Idle &
stopped with totals and statistics, attention and all-Session lists, a `mod+K`
launcher, keyboard triage, a command dock that opens New Session with a typed
task, a focused Session detail with a composer, and single and bulk Session
creation ([decision](../../docs/decisions.md#d-079)). Both docks offer
on-device dictation on Desktop (macOS): a microphone, `mod+shift+D` and
Escape, with partial text shown in place and the final text placed at the
caret ([decision](../../docs/decisions.md#d-083)). A Node without an
active Workspace context shows Get started instead of an error, and the Work
panel opens on first-run onboarding for an empty Node (also a tab, the
launcher and the `3` key): Node status, accounts with the terminal commands
to use or sign in an account, a metadata scan of existing sessions, Project
registration and adoption with native confirmation, then the New Session
sheet. Press `?` for every shortcut. The live-terminal client is retained in `src/features/terminal` but
not mounted.

Desktop also lists Sessions from this computer and the remote Nodes registered
with `maia node add`, with a Node label and filter. New Session selects its Node
before its Project and Connection. Remote Nodes refresh every 15 seconds over
the SSH bridge; a connection failure remains visible with its reason. A creation
preview stays bound to its original Node and is disabled if that Node disappears
or its registration changes. A prepared lifecycle confirmation closes when its
Node changes. Local Sessions keep the live item stream; remote Sessions read
final turn text because the SSH bridge has no attach stream yet ([D-088](../../docs/decisions.md#d-088)).

The visual language follows the owner's Pencil design: `src/ui/theme`
holds its light and dark tokens (neutral canvas, white content surfaces, ink,
positive, attention and negative signals, 16/24/28 px radii, 44/48/64 px
controls and three depth shadows), and `src/ui/molecules` the shared header,
grouped list section, row, statistic and command dock. Icons are Lucide
geometry copied under `third-party/lucide`. Inter and IBM Plex Mono are named
first in the font stacks but not bundled, so a system font renders where they
are not installed.

The target is the coordinator-first layout in the
[UI specification](../../docs/clients/ui.md): a scope switcher, one coordinator
chat per Maia, Workspace or Project scope, and scoped work beside it. A
"Create or Pair Node" journey and a switcher across personal and organization
Nodes are planned, not implemented; each SDK connection will address one
explicit existing Node.

## Development

```sh
pnpm --filter @maiaos/client lint
pnpm --filter @maiaos/client typecheck
pnpm --filter @maiaos/client test
pnpm --filter @maiaos/client build      # exports to apps/client/dist
pnpm test:e2e:client
```

`apps/client/dist` is generated output: never commit or deploy it, and never
treat it as evidence of a connected workflow. Native mobile work uses an Expo
development build; Expo Go cannot qualify audio, deep links, secure storage or
packaging.

## Documentation

- [Desktop and mobile client architecture](../../docs/clients/architecture.md)
- [UI specification](../../docs/clients/ui.md)
- [Presentation feature](./src/features/presentation/README.md)
- [Desktop shell](../desktop/README.md)
- [Repository map](../../README.md#repository-map)

## License

No license has been published yet. All rights reserved.
