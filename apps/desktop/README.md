# `@maiaos/desktop`

> **Status:** Source-implemented macOS-first/Linux-second Desktop terminal and
> credential-free voice slice; not packaged, signed, or release-qualified
> **Kind:** Private Tauri v2 desktop application for macOS and Linux

`@maiaos/desktop` hosts the locally exported `@maiaos/client` Expo web renderer in
a minimal Tauri v2 process. The current foundation proves build composition,
worktree-safe local development, and a default-deny renderer/native boundary.
The retained source candidate includes the exact 15-method reviewed renderer
local-node bridge and one short-lived Realtime token-minting command. It neither
starts nor supervises the node. The current route can stream voice through
Vercel AI Gateway. Server-bound relay confirmation and recovery are implemented
in repository source, but authenticated Pi relay remains deliberately
unavailable until the external Pi extension and native path are separately
installed and release-qualified. This is not a usable or release-qualified
Maia Desktop product.

The accepted product target is a desktop-first, full-screen, voice-first
cockpit with one persistent accessible 2D Swarm Canvas, exact focus, live
observation coverage, evidence, and trusted confirmation overlays. It has no
page-oriented dashboard and does not make the Expo web export a standalone web
application. That target is specified in
[`docs/clients/architecture.md`](../../docs/clients/architecture.md); it does
not describe current callable behavior.

## Ownership and runtime boundary

This component owns the desktop process, native window, Tauri configuration,
capability manifest, and future narrowly scoped platform glue. It must not own
projects, sessions, runtime policy, Git or filesystem decisions, credentials,
agent execution, durable product state, or a second Maia protocol.

After separate implementation and release qualification, Desktop may compose
the signed **local** `NodeBootstrap` provider and client secure-storage port for
the planned Create Node journey. That provider allocates and starts one empty
authority transactionally, waits for authenticated readiness, and returns
pairing material; it does not make the renderer or Tauri a node, and it cannot
clone another node. Self-hosted initialization remains an operator handoff and
managed creation remains an optional provider. None of this exists in the
current candidate.

The implemented Rust process registers exactly four internal commands
(`node_status`, `terminal_request`, `terminal_cancel`, and
`voice_realtime_token`) and no plugins. The only window loads repository-built
assets from `apps/client/dist`;
remote document content is not configured. Its sole capability allows only
those commands, global Tauri injection is disabled, and unused commands are
removed. The optional
`freezePrototype` hardening is disabled because Tauri's pre-document
`Object.prototype` freeze produces a blank React Native Web renderer in the
real macOS WKWebView. This is Tauri's documented default; Maia instead keeps
the renderer boundary protected by local-only content, the strict content
security policy, the sole-window capability, an exact reviewed renderer
local-node method allowlist, per-request origin validation, native-only
long-lived credentials, and hostile-
input bounds. Production content security policy permits only the exact Vercel
AI Gateway WebSocket in addition to local Tauri transports. The shell opens no
network listener, filesystem scope, credential store, child process, updater,
notification, or deep-link authority.

React Native Web creates its atomic stylesheet at runtime. Tauri's default CSP
rewriter adds a per-response nonce to `style-src`; browsers then ignore
`'unsafe-inline'`, while the later React Native style element has no matching
nonce and cannot be rendered.
The configuration therefore disables Tauri rewriting for `style-src` only and
keeps its script rewriting enabled. Inline styles are allowed for renderer
compatibility, while scripts remain local, nonce/hash governed, and denied
`'unsafe-eval'`. The configuration test asserts this deliberately narrow
exception; the locked native build and native visual check prove compatibility.

The checked-in native icon set is generated from `icons/foundation.svg` only
to make macOS, Windows, and Linux development artifacts valid. Tauri mobile
icons are intentionally omitted because Expo owns Maia's native mobile apps.
The placeholder is not an approved product brand asset and must be replaced
before packaging is enabled.

## Implemented surface

- `pnpm dev:desktop`: start Expo and Tauri with a deterministic loopback port
  derived from the current worktree path;
- `pnpm dev:desktop -- --port <port>`: override that port when a local collision
  exists;
- `pnpm test:desktop`: build the Expo export and run the complete desktop
  Chromium journey headlessly by default, without starting Tauri or a node;
- `pnpm test:desktop:headed`: explicit-authorization-only interactive
  diagnosis; unattended and worker runs must not invoke it or steal focus;
- `pnpm build:desktop`: build an unsigned, unbundled native development
  executable after exporting the Expo renderer;
- `pnpm check:desktop`: run configuration/security tests, Rust formatting,
  Clippy, Rust tests, and the native development build.

The renderer local-node IPC surface has one dedicated bounded read-only
`node_status` command and an allowlisted request transport for exactly 15
reviewed methods: the 13 terminal methods plus `workspace.context.show` and
`workspace.select`. `session.list`, `voice.pi.relay.preview`,
`voice.pi.relay`, and `voice.pi.relay.reconcile` remain denied. Rust
discovers the private desktop-owned node descriptor,
validates its identity and file permissions, reads the credential into native
memory, frames the authenticated local Unix request, zeros sensitive buffers,
and returns only the protocol response. Request identifiers are unique across
pending, active, and recently completed native work so cancellation cannot be
detached from the operation it admitted. The
descriptor path and token are never returned to JavaScript. Admission is
bounded to 16 pre-dispatch requests, of which at most four may cross the
dispatch boundary, plus 512 KiB renderer requests, 1 MiB native frames, and a
five-second deadline. Cancellation before dispatch is retryable cancellation;
cancellation, timeout, or transport failure after the dispatch boundary is an
unknown outcome and
must not be replayed.

The voice command reads `AI_GATEWAY_API_KEY` only from the Desktop process,
validates and bounds it, and mints a single-use 60-second `vcst_` client token
through the fixed HTTPS Gateway endpoint. HTTPS-only transport, no proxy,
redirect denial, a five-second deadline, one concurrent request, a one-second
cooldown, an 8 KiB response cap, exact token/expiry validation, and native
buffer wiping constrain the boundary. JavaScript receives only the token,
pinned Gateway WSS URL, validated expiry, and an empty tool list. No shell,
filesystem, MCP, generic voice tool, Pi credential, or long-lived Gateway key is
exposed.

The main window and exact configured development origin are independently
validated on every command. Production remains local custom-protocol content;
development does not trust an arbitrary localhost port. Windows is explicitly
unsupported until the process-tree and local-transport boundary is qualified.
Node sidecar startup/lifecycle, file picking, secure storage, signing,
installation bundles, updates, and native release evidence remain planned.

After separate DCP-B approval, the Tauri process may also implement a distinct
device-capability-host role for narrowly reviewed native adapters. That role
will have its own host identity, Maia grant, OS permission check, bounds, and
receipts; the renderer remains an SDK client and receives no ambient Tauri
entitlement. App-lifetime capability availability ends when Desktop exits. A
persistent capability would require a separately signed least-privileged
helper rather than keeping the renderer alive. No such bridge or helper exists
today.

## Local development and parallel worktrees

Install the repository prerequisites and verify them once per worktree:

```bash
pnpm dev:setup
pnpm dev:doctor
AI_GATEWAY_API_KEY='<private Gateway key>' pnpm dev:desktop
```

The environment variable must be supplied to the Desktop process, not embedded
in the Expo renderer or an `EXPO_PUBLIC_*` variable. Omitting it leaves text
proposal/confirmation available and makes microphone startup fail closed.

Each worktree owns its `node_modules`, Expo state, Turborepo cache, renderer
output, Tauri target directory, and deterministic development port. Rustup's
downloaded toolchains and pnpm's content-addressed store may be shared safely;
neither is product state. If two worktree hashes or another local service use
the same port, pass `--port` explicitly in one terminal.

Desktop test mode is intentionally headless by default so local automation and
parallel worktrees do not compete for foreground windows. It tests the exact
static Expo renderer in Chromium through a bounded loopback-only server. Its
port is derived from the canonical worktree path in `50000..59999`; set
`MAIA_CLIENT_E2E_PORT` to a validated `1024..65535` override after a collision.
It refuses to reuse an existing listener, so one worktree cannot silently test
another worktree's export. Native webview composition remains the separate
`pnpm check:desktop` build gate and an explicit visual verification; the
browser result is not evidence for Tauri lifecycle or native capabilities.

## Security, limits, and recovery

- Development binds the Expo server to loopback only. The worktree-derived
  port is bounded to `20000..49999`; an override must be `1024..65535`.
- Production assets are local and use a strict CSP. It permits the exact
  `wss://ai-gateway.vercel.sh` voice transport; development additionally adds
  only the selected loopback HTTP and WebSocket origins. `style-src` permits
  inline React Native Web styles; Tauri CSP rewriting remains enabled for
  scripts.
- Only `node_status`, `terminal_request`, `terminal_cancel`, and
  `voice_realtime_token` are callable, only from the main window on its exact
  trusted origin. `node_status` accepts only the exact read operation through
  the control endpoint. The request
  transport admits only the 13 reviewed terminal methods,
  `workspace.context.show`, and `workspace.select`; all other workspace,
  project, run, session, and turn methods and Pi session relay fail closed.
- The build is deliberately `--no-bundle`: approved product icons, signing, notarization,
  installer formats, updates, and rollback are not implied.
- Closing this shell has no node-lifecycle semantics because node supervision
  is not implemented.

Delete `apps/desktop/src-tauri/target` or the Expo `apps/client/dist` output to
recover from local build corruption; both are rebuildable and worktree-local.

## Dependency admission

Tauri fills the accepted native-shell boundary that Expo cannot provide.
Electron remains only the documented fallback if a measured Tauri spike cannot
meet terminal, editor, accessibility, webview, size, or updater gates. A custom
webview shell was rejected because it would recreate Tauri's reviewed
cross-platform windowing, asset protocol, capability, and packaging machinery.

The direct shell dependencies are pinned to the reviewed releases on
2026-08-11: npm `@tauri-apps/cli@2.11.4`, Rust `tauri@2.11.5`, and
`tauri-build@2.6.3`, all from the Tauri project's official npm/crates.io
publishing flow under `Apache-2.0 OR MIT`. The voice slice additionally pins
`reqwest@0.13.4` (`MIT OR Apache-2.0`) and `rustls@0.23.43`
(`Apache-2.0 OR ISC OR MIT`). They are required because the native process, not
the renderer, must perform one HTTPS client-token mint; `rustls` selects an
explicit Ring provider without ambient system proxy use. The npm package runs
no install script; it selects a prebuilt platform CLI executable. Rust
dependencies may execute Cargo build scripts and compile native system-webview
and TLS bindings during an explicit native build. Runtime network access is
limited to the fixed Gateway mint endpoint and renderer WebSocket; there is no
plugin dependency.

On arm64 macOS, the selected npm CLI packages report 381,640 unpacked bytes for
the portable wrapper and 14,527,740 unpacked bytes for the platform executable.
The 2026-08-11 locked Cargo graph now contains 441 packages including the Maia
crate (440 third-party packages); Cargo metadata reports a license expression
for every third-party package. The prior stripped release executable was
3,476,448 bytes before Realtime minting was added, so a replacement size
measurement is required. Its worktree-local Cargo target used 2.9 GB before
cleanup. Notices/SBOM, cold startup, RSS, and cross-platform release artifacts
remain missing, so this dependency admission is not release-qualified.

Upstream's 2.11.5 release audit
reports no ignored vulnerability pass: it explicitly lists unmaintained and
unsound transitive warnings, so Maia treats the current shell as source-only
and must run its own locked-closure audit before release.

The current workspace JavaScript audit also reports two high-severity
`image-size@1.2.1` parser denial-of-service advisories in Expo/Metro's build
graph. No patched upstream release exists as of 2026-08-11, and Maia applies no
blind override or suppression. The build accepts repository image assets, not
runtime renderer input, but it remains unqualified for untrusted assets until a
verified upstream fix is available; the [development reference](../../packages/README.md#development) owns the shared
dependency-security record.

The Desktop owner maintains this dependency set as one version-tested unit.
Removal deletes the Tauri package/crates and shell without changing the Expo
client or node protocol; switching to Electron requires the measured fallback
decision already described by the technology specification.

## Related specifications and decisions

- [Desktop and mobile client architecture](../../docs/clients/architecture.md)
- [Canonical roadmap](../../ROADMAP.md)
- [System architecture](../../services/README.md#architecture)
- [Technology stack](../../packages/README.md#tech-stack)
- [Device capabilities](../../services/README.md#device-capabilities)
- [Node bootstrap and multi-node client ADR](../../services/README.md#adr-014)
- [Desktop-local lifecycle ADR](../../services/README.md#adr-005)
- [Desktop-first topology ADR](../../services/README.md#adr-001)
- [Development and worktrees](../../packages/README.md#development)
- [Repository rules](../../AGENTS.md)
