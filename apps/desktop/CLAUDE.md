# `@maiaos/desktop` rules

Follow the root [AGENTS.md](../../AGENTS.md) and the
[source organization contract](../../docs/contributing/source-organization.mdx). This package
is a thin Tauri v2 host for the static export of the web app (`apps/web`),
the same UI the browser shows, not a desktop backend or a fork of the product
UI. It has no desktop-only screens. Read the
[Desktop README](./README.md), the
[client architecture](https://maia-os.vllnt.com/en/docs/clients/architecture) and the
[decision log](https://maia-os.vllnt.com/en/docs/decisions) before changing its scope.

## Ownership boundary

- Keep product routes, layout, terminal rendering, agent activity, approvals,
  and cross-device presentation in `apps/web`. The page reaches the shell only
  through `apps/web/src/host` and the SDK's `packages/sdk/src/shell`; a shell
  difference goes through that seam, and its owner makes the change.
- Keep durable authority, sessions, policy, runtime supervision, Git, PTY
  ownership, and authenticated public protocol behavior in the node and its
  owning packages. Rust must not recreate them.
- Tauri owns only window/process composition, local asset hosting, narrowly
  scoped native capability adapters, packaging, signing, updating, and the
  first explicitly approved local-node lifecycle integration.
- No renderer-facing native command is ambient. Each command requires one
  named capability, exact window scope, hostile-input validation, bounded
  output/deadline/resource behavior, typed denial, and negative tests.
- Remote content never receives native capability authority. Production loads
  the repository-built web export with a default-deny CSP.

## Predictable source shape

Use only the folders justified by implemented behavior:

```text
apps/desktop/
├── scripts/                    # deterministic build/dev/test orchestration
└── src-tauri/
    ├── capabilities/           # reviewed least-privilege manifests
    ├── src/main.rs             # dependency-light Tauri composition root
    ├── src/<native-context>/   # one cohesive capability and platform glue
    └── tests/                  # real command/capability integration proofs
```

- Keep `main.rs` declarative: construct the application, register reviewed
  commands, and install lifecycle resources. Move a capability into its own
  context before its validation, policy, platform code, and tests accumulate
  in the composition root.
- Name native contexts for owned capabilities such as `window-state`,
  `secure-store`, `file-picker`, `updater`, or `local-node-lifecycle`; never
  create generic `commands`, `helpers`, `utils`, `common`, or `platform` piles.
- Put platform variants below the capability that owns them. Do not create
  parallel macOS/Linux trees that duplicate command contracts and policy.
- Keep development scripts separated by lifecycle: environment validation,
  renderer preparation, Tauri launch, headless renderer proof, and native proof
  must have one clear owner each and compose through narrow inputs.
- Every touched context must finish at least as coherent as it started. Split
  by ownership or lifecycle reason, not merely by line count, and do not add
  placeholder layers for planned commands.

## Native security and lifecycle rules

- The real web export (`apps/web/out`, built by `pnpm build:renderer`) must
  exist before any Cargo command that expands `tauri::generate_context!`;
  never create placeholder frontend assets or rely on stale output.
- Development runs on the built export; no development server or listener
  runs. Do not add one that broadens CSP origins or exposes a LAN listener.
- Generated `apps/web/out` and `src-tauri/target` state is rebuildable,
  ignored, excluded from formatting, and never product evidence.
- The first supported qualification order is macOS, then Linux. Windows
  remains explicit `platform_unsupported` until native lifetime-tree ownership
  is proven; do not add fallback behavior or a support claim.
- A future node sidecar must remain a separate process and register all child
  and descendant ownership through the node resource manager. Tauri
  supervision does not transfer product authority into the shell.
- New crates, plugins, permissions, CSP exceptions, entitlements, filesystem
  scopes, protocols, updater keys, or network origins require dependency,
  license, threat, size, startup, and platform-parity review.

## Proof floor

- Automated Desktop work is headless-only by default and mandatory for
  unattended runs. Do not start Tauri foreground development processes,
  open a visible browser/webview, or steal application focus.
- An interactive Tauri, browser, or WebKit session requires explicit
  authorization for that exact run. Keep it bounded, foreground-visible to the
  authorizing user, and stop every spawned process immediately after the check.
- Test configuration, capability manifests, renderer build ordering, prerequisite
  ordering, and denial behavior with focused deterministic tests.
- Test renderer journeys against a clean, real web export: `pnpm test:desktop`
  runs the web app's `test:e2e:export` (Chromium on a shell-like static host),
  the default fast gate. It does not replace native Tauri (WebKit) proof.
- For native changes, run formatting, Clippy with warnings denied, Rust tests,
  and the real development build. Native visual/accessibility evidence remains
  an explicit, separately authorized qualification step; headless renderer
  evidence must not be relabeled as a Tauri webview result.
- Preserve exact Node 24.22.1, pinned pnpm, pinned Rust toolchain, worktree
  isolation, and clean-checkout reproducibility. Never bypass or weaken a gate
  because generated assets, toolchains, or platform evidence are missing.
