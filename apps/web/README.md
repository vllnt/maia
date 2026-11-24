# @maiaos/web

The Maia web app: a Next.js (App Router) application on
[`@vllnt/ui`](https://github.com/vllnt/ui) that a person opens in a browser.
It is a projection of the Node, like the panel
([`@maiaos/panel`](../panel/README.md)): it signs in the way the panel does,
and every read and write reaches the Node through `@maiaos/sdk`.

**Status: Source candidate.** The app is private and unpublished. This slice
is the shell and two live reads, in a dark monochrome workbench layout:

- **Sidebar, 240 px.** A header with the Project switcher (the active Project
  over the Node's name) and a disabled "+"; the `projects` group, where each
  Project is `# slug` with its Sessions nested, one line each with a state dot,
  the first five and then "N more…"; the `operations` group (routines, inbox,
  skills); the `nodes` group with the connected Node; and a footer with the
  agents row, the theme toggle and sign out. Rows whose screen a later version
  builds are `aria-disabled` buttons that say "Arrives in a later version."
- **Top bar, 40 px.** The breadcrumb `#project / title`, a branch badge (shown
  only once the app knows a branch; nothing supplies one yet), an overflow
  menu of Stop, Rename and Archive (all off), and the inspector toggle.
- **Inspector.** Shut by default; the top bar's toggle opens it. Its sections
  (worktree / branch / base ref, held tasks, goal state, lifecycle) say
  "Select a Session" until the Sessions slice lands.
- **Canvas.** The page, with a disabled dashed "Reply…" composer at the bottom
  of the Sessions page.

**Sessions** lists the Node's Sessions (`session.list`) and the switcher lists
its Projects (`project.list`); every other place is an empty state, "Arrives in
a later version". The app starts dark; the toggle also offers light and system.
Below 1024 px the sidebar and the inspector are overlays under the top bar.

## Serving model

```text
browser ──HTTPS──> front ──/panel/*──> Node, loopback listener (Host unchanged)
                     └────everything else──> Next, 127.0.0.1:4380
```

One HTTPS origin serves the page and the Node's API, so the page's requests
stay same-origin and the Node's session cookie (`Path=/panel/`) reaches them.

- **Production.** `next build` writes a standalone server (the config's
  `standalone` output) that listens on 127.0.0.1. An HTTPS front maps `/` to that
  server and `/panel/` to the Node's loopback listener with the `Host` header
  unchanged. The Node's `[node] panel_origin` in `config.toml` is the front's
  origin; the Node admits a `/panel/` request when its `Host` and `Origin`
  both equal that origin, or both are loopback.
- **Port.** The standalone server listens on `127.0.0.1:4380`, a fixed port
  below the checkouts' dev blocks (20000–29999) and the ports the OS hands to
  outgoing connections, so a restart never moves it and the front's mapping
  stays put. [`deploy/maia-web.service`](./deploy/maia-web.service) runs it as
  a systemd user unit; copy it to `~/.config/systemd/user/`, set the two paths
  it names, then `systemctl --user enable --now maia-web.service`.
- **Development and end-to-end tests.** `scripts/front.ts` is that front in
  about 190 lines of `node:https`, `node:http` and `node:net`, with a
  throwaway self-signed certificate that the `openssl` program makes in a
  temporary folder for the run (nothing is committed). It forwards `/panel/`,
  WebSocket upgrades included, to the Node and everything else to Next.
- **Why not Next's rewrites.** A Next rewrite to another origin proxies the
  request through `httpxy` with `changeOrigin: true` (in Next's
  `proxy-request.js`), which replaces the `Host` header with the target's and
  sends the original in `x-forwarded-host`. The Node refuses a `/panel/`
  request whose `Host` is not the configured origin, so the app uses no
  rewrites.

## Run

The ports come from the checkout's port block, so parallel worktrees never
share one (see [Ports](../../docs/contributing/development.mdx#ports)).

```sh
pnpm --filter @maiaos/web dev http://127.0.0.1:<node-port>   # or MAIA_NODE_ORIGIN
```

The command starts `next dev` on the block's dev port (first + 2) and the
front on first + 5, and prints the front's origin. Accept the self-signed
certificate once in the browser. To sign in:

1. Set `panel_origin = "<the front's origin>"` under `[node]` in the Node's
   `config.toml` and restart the Node.
2. Run `maia panel open --origin <the front's origin>`. It prints a link.
3. Paste the link, or the code at its end, into the app's "Sign-in link or
   code" field. Opening `<the front's origin>/#code=<code>` works too.

```sh
pnpm --filter @maiaos/web build   # next build, then copies the browser assets into .next/standalone
pnpm --filter @maiaos/web start   # node .next/standalone/apps/web/server.js on 127.0.0.1:4380 (PORT and HOSTNAME override)
```

## Sign-in

The same as the panel's: the code of `maia panel open` goes to
`POST /panel/session` once. The app removes a `#code=` fragment from the
address before its first request. The Node sets the HttpOnly,
`SameSite=Strict` cookie on `/panel/`, and the app keeps the session value in
the origin's session storage and sends it in a header beside the cookie. A
401 on any request, a refused code or a page with no session shows "Sign in
again" with the command to run. "Sign out" ends the session at the Node and
shows the same notice. The browser transport and the sign-in state are
`@maiaos/sdk/browser` and `@maiaos/sdk/browser/effect`, shared with the
panel; this app adds no `fetch` or `WebSocket` of its own.

## Content policy

`next.config.ts` sets a strict policy on every response: `default-src 'self'`;
`connect-src 'self'` (the Node API is on the page's own origin);
`object-src 'none'`; `base-uri 'self'`; `form-action 'self'`;
`frame-ancestors 'none'`; plus `Referrer-Policy: no-referrer`, HSTS, COOP,
`X-Content-Type-Options`, `X-Frame-Options` and `Permissions-Policy`.

`script-src` and `style-src` carry `'unsafe-inline'`, and no `'unsafe-eval'`
in production (development adds it for hot reload). A Next page needs inline
scripts for its streamed payload and for the theme script. The alternative, a
nonce, needs a per-request proxy and dynamic rendering of every page, which
gives up the prerendered pages this app serves. Moving to nonces is a
decision for a slice that already renders per request.

## Layout

| Path              | Responsibility                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------ |
| `app/`            | Routes only, plus `theme.css`: the layout, the redirect to Sessions, Sessions and the later-slice pages      |
| `src/connection`  | The transport and one read boundary: Effect services over `@maiaos/sdk/browser` and `@maiaos/client-core`    |
| `src/host`        | The host provider, the sign-in state, and the resource that turns a read into `loading`, `ready` or `failed` |
| `src/sign-in`     | The "Sign in again" notice, its field and the gate                                                           |
| `src/shell`       | The providers, the app shell, the sidebar, the top bar, the inspector, the composer and the later-slice page |
| `src/navigation`  | The sidebar's Projects, Sessions and operations, and the breadcrumb, as data                                 |
| `src/node-status` | The connection status, read from `node.status`                                                               |
| `src/projects`    | The active Project, from the list and the `?project=` choice                                                 |
| `src/sessions`    | The Sessions read and its page                                                                               |
| `scripts/`        | The dev front, the dev command, the port block and the standalone copy step                                  |
| `e2e/`            | The Playwright smoke and its test Node (never shipped)                                                       |

### Theme

`app/theme.css` overrides the `@vllnt/ui` variables after the library's
stylesheet loads, so the library's components pick up the layout without a
fork: a system monospace stack, 6 px surfaces and 4 px controls, no shadows,
and a dark palette of near-black greys with a 1 px hairline. It adds four
roles, which `tailwind.config.ts` names as colours: `sidebar`, `pill`,
`pill-border` and `composer-border`. The `.code-pill` class styles the branch
badge. Components use these tokens and the library's; no component holds a
colour literal. Muted text is `#8A8A8A` on dark because
`#737373` is 3.7:1 on the active row, under the 4.5:1 that WCAG AA asks for.

Components only render: side effects are Effect programs, lifted at the
smallest boundary. Relative imports in this app carry no `.js` extension,
because Turbopack (the Next 16 default) does not resolve a `.js` specifier to
its `.ts` source.

## Test

```sh
pnpm --filter @maiaos/web typecheck
pnpm --filter @maiaos/web lint
pnpm --filter @maiaos/web test      # unit tests: transport wiring, sign-in state, navigation, the front
pnpm --filter @maiaos/web build
```

The end-to-end smoke needs the built Node, the built CLI, the production build
and a Playwright browser:

```sh
pnpm --filter "@maiaos/node..." build
pnpm --filter @maiaos/cli build
pnpm --filter @maiaos/web build
pnpm --filter @maiaos/web exec playwright install chromium-headless-shell
pnpm --filter @maiaos/web exec playwright test --workers=1   # or: pnpm --filter @maiaos/web test:e2e
```

`e2e/shell.spec.ts` starts `services/node/dist/bin/maia-node.mjs` in test mode
in a fresh temporary root with `panel_origin` set to the front's origin,
registers a Project and creates a Session through the SDK, runs Next (the
standalone server) and the front, and signs in with the link that the built
`maia panel open --origin <front> --json` prints. It checks the shell, the
Node status "Connected", the Session in the list, the sidebar's places, the
theme switch, the inspector toggle, the disabled rows and sign out back to
"Sign in again", at 1440x900 and 390x844, with zero console errors and zero
axe violations in light and dark, with the inspector shut and open. The Node's
state and the certificate are temporary. The Playwright output
(`.artifacts/playwright/web`) and the screenshots (`.artifacts/web`, one per
screen size, theme and inspector state) are folders that git ignores.

## Limits

- The Node status is one read when the page loads. It does not follow the
  Node's events yet, so a Node that stops later shows "Connected" until a
  reload (`PENDING`: the observation stream, as in the panel).
- The Session list is one page of up to 100 Sessions of the active Project.
- The Project's slug is derived from its name (lower case, hyphens), and the
  Node's `profile` stands in for the Node's name: the Node reports neither a
  slug nor a repository yet.
- The app's own sidebar, top bar, inspector and composer are plain markup over
  `@vllnt/ui` pieces, because the library's versions do not fit the layout:
  `Sidebar` is link-only (no disabled, nested, footer or status rows);
  `TopBar` is a 56 px upper-case row; `WorkspaceSwitcher` is a row of pills,
  not a compact dropdown; `ObjectInspector` has one empty state and a large
  radius; `AIChatInput` bakes in its radius, shadow and field height and has
  no compact variant; `StatusIndicator` uses palette literals (the app uses
  `statusDotVariants`); `ThemeToggle` takes no `className`; `SidebarToggle`
  sets no `aria-expanded`; and the theme menu closes when the pointer leaves
  it, not when a theme is chosen.
