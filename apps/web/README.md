# @maiaos/web

The Maia web app: a Next.js (App Router) application on
[`@vllnt/ui`](https://github.com/vllnt/ui) that a person opens in a browser.
It is a projection of the Node, like the panel
([`@maiaos/panel`](../panel/README.md)): it signs in the way the panel does,
and every read and write reaches the Node through `@maiaos/sdk`.

**Status: Source candidate.** The app is private and unpublished. The
Sessions page is three panes in a dark monochrome workbench:

- **Sidebar, 240 px.** The `PROJECTS` group (a muted header with a filter
  button that filters the names in the page, and a disabled "+"): each Project
  is `# slug`, and a click opens the Project's major Session. Under it, one
  truncated line per other Session, with a mark on the right (an amber `?` for
  a Session that waits on an answer or an approval, a red `!` for one that is
  blocked or failed) and its age (`19m`, `1h`, `12h`). A folded Project shows a
  quiet count of the Sessions that need you. Below: the `Operations` rows
  (routines, inbox, skills), the connected Node with its health, "Your agents",
  "Settings", the account row with the theme toggle and sign out. Rows whose
  screen a later version builds are `aria-disabled` buttons that say "Arrives
  in a later version."
- **Centre.** A 40 px top bar: the Project's name, or `#project › title` when a
  Session is drilled into, then Search and Project settings (both off) and the
  right-pane toggle (`aria-expanded`, `aria-controls="right-pane"`). Under it
  the transcript of the Session (`session.history.read`, read again every three
  seconds) and the composer: a dashed container with a disabled attach button,
  the harness, model and effort the record carries, and a bordered Send. While
  a turn runs the field says whether a message queues behind the turn or
  steers it, and a quiet toggle picks; a steer asks the Node to preview and
  then asks the person to confirm.
- **Right pane, 288 px.** Opens with a wide window, shut on a narrow one.
  **Threads** (first on a major Session) groups the Project's other Sessions
  into Needs you, Working, Idle and Done, each with a count. **Details**
  (first on a Session drilled into) shows the worktree, branch, base ref and
  harness the record carries, and Rename, Stop and Archive, each through the
  SDK with the Node's own words on a refusal; Stop and Archive ask first.

The app starts dark; the toggle also offers light and system. Below 1024 px
the sidebar and the right pane are overlays under the top bar, and a tap
beside either shuts it. The Menu button shuts an open pane, so the two never
stack, and choosing a Session in Threads shuts the pane.

The page decides in two functions. `bucketOf` (`src/session-state`) puts a
Session in one section from its `status`, its `state` and the Node's
`attention` flag, over every literal of the protocol, and a test fails when a
literal has no section. `majorSessionOf` picks the Project's major Session:
its newest root Session. Every Session is a root today because the record has
no parent field.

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

| Path                | Responsibility                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| `app/`              | Routes only, plus `theme.css`: the layout, the redirect to Sessions, Sessions and the later-slice pages |
| `src/connection`    | The transport, one read boundary and one write boundary: Effect services over `@maiaos/sdk/browser`     |
| `src/host`          | The host provider, the sign-in state, the polling resource and the command state                        |
| `src/sign-in`       | The "Sign in again" notice, its field and the gate                                                      |
| `src/shell`         | The providers, the app shell and the later-slice page                                                   |
| `src/sidebar`       | The sidebar: the PROJECTS tree, the operations rows and the footer                                      |
| `src/tree`          | The sidebar's tree as data: Projects, sub-sessions, marks and ages                                      |
| `src/top-bar`       | The 40 px bar, the breadcrumb and the right-pane toggle                                                 |
| `src/workbench`     | The centre: the Sessions page that joins the panes, and the right pane's open state                     |
| `src/stream`        | One Session's transcript and running turn, and the transcript view                                      |
| `src/composer`      | The composer: its field, the harness line, Send, and the queue, steer and send commands                 |
| `src/threads`       | The right pane: Threads, Details and the Rename, Stop and Archive commands                              |
| `src/session-state` | Pure Session logic: buckets, marks, the major Session, threads and ages                                 |
| `src/sessions`      | The Sessions read, shared by the panes, and the Session the address names                               |
| `src/projects`      | The Projects read and the active Project                                                                |
| `src/navigation`    | The places, addresses and breadcrumb as data                                                            |
| `src/node-status`   | The connection status, read from `node.status`                                                          |
| `src/rows`          | The disabled row and icon button for what a later version builds                                        |
| `src/overlay`       | The tap target that shuts a sheet on a narrow screen                                                    |
| `src/testing`       | Fixtures and the fake page for unit tests (never shipped)                                               |
| `scripts/`          | The dev front, the dev command, the port block and the standalone copy step                             |
| `e2e/`              | The Playwright specs, the seeded fixtures and their test Node (never shipped)                           |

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

`e2e/stack.ts` starts `services/node/dist/bin/maia-node.mjs` in test mode in a
fresh temporary root with `panel_origin` set to the front's origin, registers
two Projects and creates ten Sessions through the SDK (`e2e/seed.ts`), runs
Next (the standalone server) and the front, and signs in with the link that
the built `maia panel open --origin <front> --json` prints.

- `e2e/shell.spec.ts`: sign-in with the printed code and the pasted link, the
  Node status, the rows and icons that wait for a later version, the layout at
  each size, and sign out.
- `e2e/panes.spec.ts`: the tree with marks and ages, a Project opening on its
  major Session, Threads with its counts, a thread opening as `#project ›
title`, the right-pane toggle, Details, the confirmations, the composer
  states and Rename that survives a reload. It also takes the screenshots.

Both run at 1440x900 and 390x844. Each test checks zero console errors and
zero axe violations, in dark and in light. The screenshots go to
`WEB_SHOTS_DIR`, or to `.artifacts/web`, which Git ignores, as does the
Playwright output (`.artifacts/playwright/web`).

**What is real and what is laid over.** The test Node starts no process, so
every Session it holds is an idle record. The projects, the Sessions, their
titles and revisions, and every command (Rename above all) are the Node's own.
`e2e/faked.ts` lays the rest over what the page reads, so the panes show every
state: the status, age, harness, model, effort and worktree of each Session in
`session.list`, and the transcript and the running turn (`session.history.read`
and `turn.queue.list`). Nothing else is changed, and every command reaches the
Node.

## Limits

- The Node status is one read when the page loads. It does not follow the
  Node's events yet, so a Node that stops later shows "Connected" until a
  reload (`PENDING`: the observation stream, as in the panel).
- The transcript and the Sessions are polled (every three seconds, and after
  each command) and not followed live; `@maiaos/client-core` has no stream of
  a Session's transcript yet.
- The Session list is one page of up to 100 Sessions per Project.
- The Project's slug is derived from its name (lower case, hyphens), and the
  Node's `profile` stands in for the Node's name: the Node reports neither a
  slug nor a repository yet.
- A Session record carries no live step, no pull request, no unread marker, no
  goal and no held tasks, and a history message carries no time. The panes
  show none of them and make nothing up. The Node has no model list, and the
  harness of a Session cannot change from this page: `session.switch.preview`
  and `session.switch.confirm` exist and a later slice wires them. The
  harness ids of `harness.installed.list` can differ from the executor kind
  a record carries for the same harness, so the selector lists what the Node
  found and adds the harness of the record when it is missing.
- The Node answers `harness.installed.list` with `role_denied` to a panel
  session, because the operation has no feature registry entry that gives it
  a role. The selector then shows the harness, model and effort of the
  record alone, and the browser logs the refusal as a console error. The
  operation needs a registry entry with a read risk.
- The app's own sidebar, top bar, panes and composer are plain markup over
  `@vllnt/ui` pieces, because the library's versions do not fit the layout:
  `Sidebar` is link-only (no disabled, nested, footer or status rows);
  `TopBar` is a 56 px upper-case row; `WorkspaceSwitcher` is a row of pills,
  not a compact dropdown; `AIChatInput` bakes in its radius, shadow and field
  height and has no compact variant; `StatusIndicator` uses palette literals
  (the app uses `statusDotVariants`); `ThemeToggle` takes no `className`; and
  the theme menu closes when the pointer leaves it, not when a theme is
  chosen.
