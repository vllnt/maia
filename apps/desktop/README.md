# `@maiaos/desktop`

> **Status:** Source-implemented macOS-first/Linux-second Desktop terminal and
> credential-free voice slice; not packaged, signed, or release-qualified
> **Kind:** Private Tauri v2 desktop application for macOS and Linux

`@maiaos/desktop` hosts the locally exported `@maiaos/client` Expo web renderer in
a minimal Tauri v2 process. The current foundation proves build composition,
worktree-safe local development, and a default-deny renderer/native boundary.
The retained source candidate includes the exact 35-method reviewed renderer
local-node bridge and one short-lived Realtime token-minting command. It neither
starts nor supervises the node. The current route can stream voice through
Vercel AI Gateway and use Maia Node's bounded prompt plus `ask`/`status` tool
orchestrator. Server-bound relay confirmation and recovery are implemented in
repository source, but authenticated Pi relay remains deliberately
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

The mounted managed-agent selector retains one immutable preview identity and
requires explicit confirmation of the Node proof. After submission, **Check result**
uses public SDK `turn.show` through strict native `{ turnId }` parameters. It reads
only the retained submitted turn and Session, fences Workspace context and selection
generations, and allows Session revisions to advance. The view separates submission
receipts from current Node phase, completed `responseText` (at most 32 KiB), and
bounded failure reason codes. Read errors preserve the receipt and report unknown
current state. After an uncertain confirmation, **Check receipt** reads the original
command through SDK `receipt.get` with strict native `{ commandId }` parameters.
Only correlated actor, command, method, receipt, Session, and canonical turn input
evidence restores queued status; missing or mismatched evidence remains uncertain.
This read never reconfirms or dispatches a turn. Selection and Workspace changes
fence recovery. Editing/cancel cannot dismiss an uncertain send; New managed request
is an explicit reset, with manual Session refresh for a fresh revision. No polling,
model confirmation, or generic mutation is added. On an explicitly selected
managed voice destination, the orchestrator's status tool can read that retained
turn and return bounded output through the existing Realtime feedback mode.
This is tested with inert audio, not qualified physical speech.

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

The implemented Rust process registers exactly seven internal commands
(`node_status`, `terminal_request`, `terminal_cancel`,
`observation_subscribe`, `observation_cancel`, `voice_realtime_token`, and
`microphone_permission`) and no plugins. The only window loads repository-built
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
long-lived credentials, and hostile-input bounds. Production content security
policy permits only the exact Vercel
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

The renderer local-node surface has one dedicated bounded read-only
`node_status` command and an allowlisted request transport for exactly 35
reviewed methods: the 13 terminal methods, `workspace.context.show`,
`workspace.select`, the two voice-orchestrator methods, and the three bounded
voice Pi relay methods, two managed-turn preview/confirm methods, plus read-only
`session.list`, `session.show`, `turn.show`, and `receipt.get`, plus read-only
`container.list` and `container.show`. The two container reads accept exact
bounded page parameters; show requires a human `container_*` identity. No
container or Project mutation is admitted by this addition. The transport also
admits `interaction.list`, `interaction.show` and record-only `interaction.respond`,
plus `presentation.catalog.show`, `presentation.workspace-directory.show`,
`presentation.project-list.show` and `presentation.session-list.show`. The Project-list read is bound to an exact
container and the current portfolio catalog; it does not alter focus or admit
mutations. Presentation requests pin the exact authored catalog and reject
attached Invocation or invented authority fields. They use the existing terminal
transport; no new native command or capability is introduced. Full native
catalog-v2/Session-list qualification remains pending. Session-list admission
requires exact container/Project revisions, a separate optional membership cursor,
and bounded numeric Session pagination. Membership authority stays in Node.
The reads use strict typed native parameters and existing SDK result schemas;
they add no turn or Session mutation authority. Every other local-node method
remains denied. The transport grants no relay authority: Maia Node still validates,
previews, reconciles, verifies the exact trusted-client confirmation,
deduplicates, persists, dispatches, and issues receipts, and final dispatch
fails closed while its external Pi relay adapter is absent.

Both native request commands read the ordinary Node API v1 private descriptor
with no-follow, owner, mode, link, race, and size checks. They validate the exact
default-profile ready identity and canonical numeric IPv4-loopback HTTP
endpoint, post unchanged SDK-generated envelopes to the fixed operations path,
and add the private bearer only in Rust. Proxy use and redirects are disabled;
no Origin, cookie, or browser fetch-metadata authority is added. The HTTP
authorization header is sensitivity-marked for redaction, and native-owned
credential and authorization buffers are wiped; this does not claim
zeroization of library-internal copies. The descriptor and bearer never enter
JavaScript.

Before every `terminal_request`, Rust snapshots the descriptor and credential,
sends an authenticated `node.status` preflight under a distinct internal
message identifier, and verifies instance, PID, profile, start time, and ready
lifecycle. It then re-reads and compares the descriptor and credential
immediately before dispatch. A restart or credential rotation fails closed
without sending the requested operation. The probe and operation share one
absolute five-second deadline; only the operation crosses the dispatch
boundary. Correlated HTTP 200 successes and correlated 4xx/5xx protocol errors
return to the SDK. An exact uncorrelated 401 authentication rejection is a safe
credential failure. Cancellation, timeout, connection loss, invalid JSON,
truncation, oversize, or invalid correlation after operation dispatch is
uniformly `outcome_unknown` and must not be replayed. The read-only status
command retains its retry-safe post-dispatch transport semantics.

Request identifiers are unique across pending, active, and recently completed
native work so cancellation cannot detach from the admitted operation.
Admission remains bounded to 16 pre-dispatch requests, of which at most four
may cross the dispatch boundary, plus 512 KiB renderer requests, 1 MiB native
responses, and the five-second absolute deadline.

The voice command reads `AI_GATEWAY_API_KEY` only from the Desktop process,
validates and bounds it, and mints a single-use 60-second `vcst_` client token
through the fixed HTTPS Gateway endpoint. HTTPS-only transport, no proxy,
redirect denial, a five-second deadline, one concurrent request, a one-second
cooldown, an 8 KiB response cap, exact token/expiry validation, and native
buffer wiping constrain the boundary. JavaScript receives only the token,
pinned Gateway WSS URL, validated expiry, and an empty tool list. The exact
`maia` tool and versioned prompt arrive separately from Maia Node through the
SDK-backed request transport. No shell, filesystem, MCP, generic voice tool, Pi
credential, or long-lived Gateway key is exposed.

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

### macOS microphone permission metadata

`src-tauri/Info.plist` declares `NSMicrophoneUsageDescription` for user-started
voice conversations. Starting the microphone asks the operating system, not Maia:
macOS shows the system Allow/Don't Allow dialog and records the choice under
System Settings → Privacy & Security → Microphone. Linux defers to the desktop
portal at capture time. Windows remains `platform_unsupported`.
Tauri merges this conventional file into future macOS
bundles and embeds it in development executables through its existing code
generator. The Cargo `custom-protocol` feature is build-only (enabled by Tauri
CLI), not an unconditional dependency feature: upstream skips development
plist embedding when that feature is enabled. Plain release executables built
with `--no-bundle` are not qualified for microphone use; release packaging
remains disabled. No plugin, camera permission, or sandbox entitlement is added.

This metadata is a prerequisite, not a grant or proof of capture. macOS privacy
consent and an available input device are still required. Missing metadata was
observed in the prior development binary; it is not established as the sole
cause of microphone startup failure. Physical capture, Gateway connection, and
audible playback still require the separately authorized live check below.

### Standalone Realtime conversation

With authoritative Workspace context ready, press the microphone button to
start a conversation; selecting a managed Session is not required. Spoken
feedback defaults to enabled. Managed Session selection is only for routing
explicit agent requests, not for ordinary Realtime conversation.

A live authorized check of the native token-mint implementation succeeded.
Gateway returned a 732-byte `vcst_` token; both native and client-core validators
now accept up to 2 KiB while preserving prefix, character, expiry, endpoint,
and empty-tool validation. The opt-in Rust test
`voice_bridge::tests::live_gateway_mints_bounded_ephemeral_token` performs the
same native HTTPS mint without printing credentials or tokens. This establishes
Gateway authentication and token minting, not native microphone capture,
WebSocket connection, or audible playback.

An authorized native development check reproduced OpenAI's exact startup
rejection: `Invalid schema for function 'maia': schema must have type 'object'
and not have 'oneOf'/'anyOf'/'allOf'/'enum'/'const'/'not' at the top level.`
The protocol now generates an object declaration while Node retains strict
per-action validation. With the rebuilt ordinary default-profile Node and the
actual port-49872 Tauri renderer, the native microphone control reached
**Listening** and remained there across observations more than three seconds
apart. Microphone capture was muted and both owned processes were stopped.
This establishes native startup and connected-state stability, not audible
playback, transcription, managed-agent execution, or release qualification.
Temporary provider-message instrumentation was removed after diagnosis.

### Opt-in live headless voice diagnostic

`apps/client/e2e/live-voice.spec.ts` composes the fresh exported renderer and
installed Realtime SDK with the real native Node/Gateway adapters. The Rust
`live_voice_fixture.rs` module exists only in the test binary: it accepts at
most 12 private pipe requests, restricts Node methods to status, Workspace,
voice context and Session reads, and mints at most one ephemeral token. It adds
no production command or listener. Long-lived credentials remain native-side.

Build the native library tests with `cargo test --manifest-path
src-tauri/Cargo.toml --locked -j2 --lib --no-run` from `apps/desktop`. Set
`MAIA_LIVE_NATIVE_TEST_BINARY` to the absolute test executable path reported by
Cargo. With an ordinary default-profile Node ready, a fresh client export, and
explicit paid authorization, privately supply `AI_GATEWAY_API_KEY`, set
`MAIA_LIVE_VOICE=1`, then run `pnpm --filter @maiaos/client exec playwright test
e2e/live-voice.spec.ts --project desktop-webkit --workers=1`. Do not invoke the
Rust fixture with inherited stdout: its private pipe carries the ephemeral
token. The normal test suite skips the live journey. Never run it repeatedly
without renewing the bounded provider budget.

The microphone source is inert. The test seeks real provider audio and text
frames from the Node-instructed greeting, not physical speech or audible
playback. Trace, video and screenshots are disabled; cleanup closes the page,
and retained diagnostics contain bounded counts/codes, not tokens or text.
An authorized retry after the native JSON key-order protocol fix observed one
Gateway socket, hyphenated Realtime events including `session-updated` and
`response-create`, 7 audio frames and 13 transcript frames, then mute. That is
headless Node/Gateway greeting-frame evidence with an inert microphone. It is
not physical speech capture, audible playback, or native-window qualification.

### Live managed-agent voice acceptance check

This manual check remains **unqualified**. It requires a running local Node,
a configured Workspace focus, an activated idle managed Maia Agent Session,
and authorized provider access for both the agent and Realtime voice. Desktop
does not create or activate that Session. Use a disposable test project and a
harmless request; do not use customer data or production tasks.

1. Launch `pnpm dev:desktop` with the Gateway key supplied privately to the
   Desktop process. Do not paste credentials into the renderer, transcript, or logs.
2. Select the exact managed Session, choose **Use for voice**, then start the
   microphone. Verify the displayed destination before speaking.
3. Ask for a short, read-only summary. Verify the preview's Session, revision,
   and text. Confirm with the UI action; spoken approval must not send a turn.
4. Verify a queued receipt, then use **Check result** or ask for status. Verify
   Node-reported completion and output; queued alone is not success.
5. Check muted/spoken-feedback behavior. Change Workspace or Session and verify
   the old voice route cannot submit another preview; reconnect for a new target.
6. Stop the microphone and close Desktop. Verify capture stops. If dispatch has
   an uncertain outcome, reconcile the retained receipt before creating new work;
   do not repeatedly confirm or assume that stopping audio cancels the agent turn.

Record only pass/fail observations and non-secret identifiers. Do not retain raw
recordings or personal transcripts. Automated evidence covers the full default
Node suite (1,638 passed, 26 skipped), 18 browser journeys, and the real native
bridge's bounded read/denial/cleanup checks. It does not replace this live check
or establish signing, release, or provider qualification.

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

The ignored production-adapter tests are opt-in headless proofs against an
already running, ordinary built Node using the default profile in a disposable
test root. They do not start or stop a Node and normal Rust test runs skip them.
After the caller creates that fixture, run the status test, the allowed
`workspace.context.show` operation test, or
`built_node_managed_reads_and_denials_use_production_adapter` with its absolute
private descriptor path. The managed test requires an empty disposable Node: it
qualifies empty project-filtered `session.list`, exact missing `session.show` and
`turn.show` targets, and Node `storage_conflict` rejection of syntactically valid
managed preview/confirm requests without an issued voice context. It checks the
list remains empty afterward. This is real native HTTP adapter evidence, not a
successful managed turn, valid-proof verification, provider execution, or native
webview qualification:

```bash
MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR='<private-path>/connection.json' \
  cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml \
  terminal_bridge::tests::built_node_terminal_production_adapter_matches_sdk_wire \
  -- --ignored --exact
```

### Opt-in portfolio read proof

`terminal_bridge::portfolio_read_fixture::built_node_portfolio_reads_preserve_execution_focus`
uses the production native adapter against an explicitly supplied disposable Node.
Set `MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR`, `MAIA_PORTFOLIO_CONTAINER_ID`, and
`MAIA_PORTFOLIO_PROJECT_ID`; optionally set `MAIA_PORTFOLIO_SESSION_ID` to require
an exact Session detail read. The fixture performs ordinary reads, checks missing
container denial, and compares execution context before and after. It creates no
data, launches no provider, and adds no production command. Normal Rust tests skip
it. This proof is distinct from native-window or user qualification.

## Security, limits, and recovery

- Development binds the Expo server to loopback only. The worktree-derived
  port is bounded to `20000..49999`; an override must be `1024..65535`.
- Production assets are local and use a strict CSP. It permits the exact
  `wss://ai-gateway.vercel.sh` voice transport; development additionally adds
  only the selected loopback HTTP and WebSocket origins. `style-src` permits
  inline React Native Web styles; Tauri CSP rewriting remains enabled for
  scripts.
- Only `node_status`, `terminal_request`, `terminal_cancel`,
  `observation_subscribe`, `observation_cancel`, `voice_realtime_token`, and
  `microphone_permission` are callable, only from the main window on its exact
  trusted origin. `observation_subscribe` relays the Node's `observe.events`
  WebSocket: it admits one subscribe message for the ready Node's own
  instance scope, adds the bearer natively (the Node refuses any upgrade with
  a browser `Origin`), forwards text frames up to 256 KiB unchanged over a Tauri
  channel, and keeps at most four relays. `node_status` accepts only the exact read operation over
  authenticated numeric-loopback Node API HTTP. The same bounded HTTP policy
  carries only the 34 reviewed request methods after its authenticated identity
  preflight. All other workspace, project, run, Session, turn, and terminal
  methods fail closed; Pi dispatch separately fails closed in Maia Node while
  its external relay adapter is absent.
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

## Development-only native UI checks

`scripts/native-ui.swift` is a standalone macOS Accessibility adapter, not a
Desktop command or renderer capability. Compile it with `swiftc -parse-as-library`.
It accepts one bounded JSON request on stdin: `preflight`, `inspect`, or `press`.
Inspection requires the exact owned PID and canonical `maia-desktop` executable.
A press additionally requires the prior snapshot digest, kernel process birth
identity, exact element path and full untruncated button label. Each request
allows at most one `AXPress`; stale, ambiguous, disabled and unavailable targets
fail closed. A successful dispatch is not proof of a recorded answer: verify
through the public CLI afterwards. Never retry an uncertain press blindly.

The adapter bounds input to 4 KiB, output to 64 KiB, traversal to 2,000 nodes and
32 levels, and native work to seven seconds. It uses public OS APIs only; no
renderer evaluation, answer shortcut, clipboard, keyboard or mouse injection.
Kernel birth time is required because directly launched development binaries can
have no LaunchServices launch date. Accessibility permission is required;
`preflight` reports Screen Recording permission separately and never requests or
bypasses it. There is no native screenshot qualification while that permission
is denied.

Deterministic policy checks perform no UI action:

```bash
swiftc -D NATIVE_UI_TESTING -parse-as-library \
  scripts/native-ui.swift scripts/native-ui-tests.swift -o /tmp/maia-ui-tests
/tmp/maia-ui-tests
```

Visible native checks require explicit authorization, an owned disposable Node
and window, retained evidence, and prompt cleanup. Label their evidence
**agent-operated**, never human input. Current source and partial native
navigation checks do not by themselves qualify the full interaction journey.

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
