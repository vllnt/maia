# @maiaos/web

The Maia web app: a Next.js (App Router) application on
[`@vllnt/ui`](https://github.com/vllnt/ui) that a person opens in a browser.
It is a projection of the Node, like the panel
([`@maiaos/panel`](../panel/README.md)): it signs in the way the panel does,
and every read and write reaches the Node through `@maiaos/sdk`.

**Status: Source candidate.** The app is private and unpublished. The
Sessions page is three panes in a dark monochrome workbench:

- **Sidebar, 240 px.** The `PROJECTS` group (a muted header with a filter
  button that filters the names in the page, and a "+" that opens
  [New Session](#new-session)): each Project is `# slug`, a click opens the
  Project's major Session, and its own "+" (on hover, or always on a narrow
  screen) opens New Session with that Project chosen. Under it, one
  truncated line per other Session, with a mark on the right (an amber `?` for
  a Session that waits on an answer or an approval, a red `!` for one that is
  blocked or failed) and its age (`19m`, `1h`, `12h`). A folded Project shows a
  quiet count of the Sessions that need you. Below: the `Operations` rows
  (routines, inbox, skills), the connected Node with its health and, when the
  updater recorded one, its version in muted mono (the row opens
  [Updates](#updates)), "Your agents", "Settings", the [usage meters](#usage-meters)
  and the account row with the theme toggle and sign out. Rows whose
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

## New Session

The "+" of the `PROJECTS` header, or of a Project's row, opens a dialog in
which a person starts a Session in a Project with its first message. Closing
it (Cancel, Escape or the close button) gives focus back to the "+" that
opened it. It has four fields, each fed from the Node:

- **Project** (required): the Projects the app read. The header's "+" chooses
  none; a row's "+" chooses its Project.
- **First message** (required, several lines): the Session's first turn.
  Surrounding spaces go. Its bound is the SDK's `MAX_TURN_INPUT_BYTES`
  (16384 UTF-8 bytes), the one `turn.send` takes. Ctrl+Enter or Cmd+Enter
  sends.
- **Title** (optional): surrounding spaces go, an empty title is left out, and
  `session.create`'s own schema checks any other before the page sends it
  (one line of 1 to 80 characters).
- **Harness**: the harnesses `harness.installed.list` found (the composer's
  `harnessOptions`), after "Node default". The Node refuses that read to a
  panel session today (`role_denied`), so the dialog shows no selector and
  the Node picks the executor. The Node offers no model or effort for an
  installed harness, so neither field appears.

Start Session runs the SDK's session-creation flow, the one
`@maiaos/client-core` wraps, and adds no request of its own:
`planSessionCreation` reads the Project's Workspaces (`workspace.list`, the
first ready one) and mints the command IDs, then `createSessions` with
`split: "whole"` sends `session.create` and `session.start`, reads
`session.show` until the Session runs, and sends the message as `turn.send`.
`src/new-session/commands.ts` lifts the two Promise forms into one Effect.

While the flow runs the dialog stays open, holds its fields and names the
step: creating, starting, waiting, sending. Closing the dialog stops the run;
what the Node already made stays. When the first turn went, the dialog closes
and the centre opens the Session.

When a step fails the input stays, and the dialog names the step and shows
the Node's words for it. When the Session exists by then, the dialog says so
and links to it. Retry runs the same plan with the outcome of the last run,
so every request goes under its first command ID and the Node answers with
the same Session and turn: a retry makes no second one. After a run that may
have made a Session the fields stay held, so Retry cannot ask for another.

`session.create` and `session.start` are `confirmation: none`. `turn.send` is
`trusted-client-required`: the person who typed the message and pressed
Start Session confirmed it, as with Send in the composer, so the dialog adds
no second prompt.

The pure functions of `src/new-session/form.ts` decide all of it:
`newSessionForm` (the fields' problems and the flow's input), `nextRun` (a
new run or a retry), `runningStep` (the step of an outcome) and `failureOf`
(the failed step, the Node's words and the Session that exists).

## Session commands

In a Session's chat, a line that starts with `/` opens the command menu:
Maia's own commands, then the commands the Session's executor declares
(`session.command.list`) under its name, "Claude Code" or "Codex CLI". An
executor command named like one of Maia's in reach stays out of the menu,
so `/goal` is Maia's where the shown Session's goal is in reach (it opens
the goal sheet with its text) and the executor's elsewhere, as Send runs
it; `/task` adds a task to the board. `src/shell-data/session-commands` reads each shown Session's list
every 30 seconds while the page shows, when it shows again and after a
confirmed command, and keeps the last good list when a read fails or the
set of Sessions changes. A Session the Node has no command for
(`command_not_implemented`, `unsupported_method`), or whose list the
person may not read, lists none, so Send never waits on a list that does
not come. Any other failed read lists nothing yet and reads again after 3
seconds; meanwhile a `/word` line waits with "Couldn't check this
Session's commands. Trying again…". A repository's own command is listed
as read-only.

- **Runnable.** A typed or picked command goes to `session.command.preview`
  at the Session's revision, never as a message, since the Node refuses a
  `turn.send` whose first word is a declared command. A mutating one asks
  over the composer, in the page: what it does, Run (focused) and Cancel
  (or Esc). One that reads runs at once with a status line. The class the
  preview names wins over the list's. Run sends `session.command.confirm`
  under the preview's command ID, once (the fork flow's latch), and an
  offer past its end, or a conflict on confirm, sends nothing and offers Ask
  again. A confirm the Node never answered says the command may have run and
  offers Try again, under the same command ID. The Node reconciles it: a
  turn that command ID already queued answers with its receipt as a
  duplicate, even past the offer's end, so the command runs at most once
  (a repository's own command reconciles only while the offer holds). A
  conflict on Try again keeps "may have run", never "expired". The draft empties when the
  Node took the command, if it still holds the line it held at Send. Run, Cancel and Esc hand the focus back to the field. Desktop
  shows its native confirmation for `session.command.confirm` too.
- **Held.** A refused command's row is `aria-disabled` and says what to do in
  the app instead; Send waits. So does text after a command that runs alone,
  a command on its way (the Compact context button waits too), a command
  line and the executor's rows while another Session's command is on its
  way or while this Session's last command may have run, and a `/word` line
  before the Session's first answer ("Checking this Session's commands…").
  Mod+Enter's background start waits the same way.

The header's Compact context button shows while the executor runs
`/compact`, and asks the same way. In the transcript, a person's message that
starts with a declared command the Session runs shows the command as a mono
chip, then the rest of its text. The words a person reads never name an
operation ID (`src/shell-data/session-commands/map.ts`).

## Updates

`/updates` opens from the sidebar's Node row. For each Node the updater
records it shows, top to bottom: **Version**, **Available**, **Policy**,
**State** and **Actions**. The page uses eight operations: `node.update.show`,
`node.update.check` and `node.update.policy.get` (read together every five
seconds), `node.update.policy.set`, `node.update.pause`, `node.update.resume`,
and `node.update.rollback.preview` then `.confirm`.

- **Version.** The version the updater recorded and when it reached the Node,
  then the check's channel and, beside the connected Node's own record (the
  check's `node`), the version it runs.
- **Available.** The release the updater's last run found on the channel, and
  when it checked. "Up to date" means that release is the version the Node
  runs; before the first run the page says "None recorded yet" and "Not
  checked yet", never "Up to date". `releaseDisplay` (`src/updater`) is the one
  pure function that turns the check and the policy into these lines. With a
  release to install, a quiet line says installing from the page arrives in a
  later version; the page has no "Update now" button yet.
- **Policy.** Automatic, Notify and Manual, with the Node's value selected and
  nothing else. A press sends `node.update.policy.set` with the revision the
  page read (compare-and-set); the control takes no press until the Node
  answers, and the page then reads again, whatever the answer. A stale
  revision shows the Node's own sentence and the read brings the newer value,
  so the page never overwrites it. A policy file the Node cannot read shows as
  Manual, the policy the updater applies then, with a note; choosing a policy
  writes the file again. During a pause a note says the pause wins over the
  policy, with its reason.
- **A refused read.** A check or a policy the Node refuses leaves its place
  unavailable in the Node's words while the rest of the page shows. A Node
  that does not answer any of the three reads counts as restarting.

- **State.** `displayState` (`src/updater`) is one pure function over every
  variant of a record: repair, installing, rollback requested, failed,
  watching, paused (with its reason) and unknown (with its reason), else idle.
  A pause beside a stronger state shows as a note under it.
- **Pause and Resume** act on the updater as a whole, because the Node keeps one
  pause flag per machine. The reason is optional and the Node keeps it.
- **Rollback** is a preview, then a confirmation dialog that names the Node,
  the version the rollback leaves and when the confirmation expires, then the
  confirm under the preview's command ID. The page then shows the receipt, or
  the Node's words for a refusal. A confirmed rollback waits for the updater's
  next run, and a pause does not stop it.
- **Node restarting.** A request the Node did not answer (a transport error,
  a timeout or the front's gateway page, which `classifyFailure` sorts as
  unreachable) shows "Node restarting" and not an error. The page retries on
  an Effect schedule (a second, doubling to four seconds, for one minute),
  reads again on success, and shows the plain error after the minute. An answer
  of the Node, such as `role_denied`, is never a restart: the section shows
  "Updates are not available to this session" with the Node's text.

## Usage meters

The sidebar shows the usage of each account under the "Settings" row, and every
figure comes from `connection.usage.show` through `@maiaos/sdk`. The page reads
`connection.list` for the account ids (the first 100, and not a gateway, which
the Node refuses), then `connection.usage.show` for each, never with `refresh`,
so the page never makes the Node read a vendor. It reads again 60 seconds
after each answer (an Effect schedule) and whenever the window regains focus.

The Node gives a percent per window (`usedPercent`, 0 to 100, with an optional
`resetsAt` and `windowMinutes`) and no used or limit count, so a meter row is
the window's name (its length, `5h` or `7d`, else its kind), a 1 px bar filled
to the Node's percent, the figure and, when the Node gave one, the reset time
(`in 3h`, `2h ago`). `displayUsage` (`src/usage`) is the one pure function
behind it, total over every variant of an answer. It adds no limit, total or
percent. An account the Node says has no usage shows the Node's own message,
or the reason in plain words, and no meter. An account with neither windows
nor a reason is left out, and with no account at all the sidebar renders no
Usage block. A read the Node refuses (`role_denied`) or does not answer shows
nothing, and a refresh that fails keeps what the sidebar already shows.

## Serving model

```text
browser ──HTTPS──> operator's front ──> maia-web-front, 127.0.0.1:4380
                                          ├─ /panel/*  ──> Node, loopback listener (Host unchanged)
                                          └─ the rest  ──> the live colour
                                                            maia-web@blue  127.0.0.1:4381
                                                            maia-web@green 127.0.0.1:4382
```

One HTTPS origin serves the page and the Node's API, so the page's requests
stay same-origin and the Node's session cookie (`Path=/panel/`) reaches them.

- **Production.** `next build` writes a standalone server (the config's
  `standalone` output) that listens on 127.0.0.1. The operator's HTTPS front
  maps everything to `maia-web-front` on 127.0.0.1:4380, which splits `/panel/`
  from the rest. The Node's `[node] panel_origin` in `config.toml` is the
  front's origin; the Node admits a `/panel/` request when its `Host` and
  `Origin` both equal that origin, or both are loopback.
- **Ports.** 4380 (the front proxy), 4381 (blue) and 4382 (green) sit below the
  checkouts' dev blocks (20000–29999) and the ports the OS hands to outgoing
  connections, so a restart never moves one. `pnpm start` runs one standalone
  server on 4381 for a quick look; do not run it beside the units.
- **Development and end-to-end tests.** `scripts/front/front.ts` is a front in about
  110 lines over the same forwarding code (`scripts/serve/forward/forward.ts`), with a
  throwaway self-signed certificate that the `openssl` program makes in a
  temporary folder for the run (nothing is committed). It forwards `/panel/`,
  WebSocket upgrades included, to the Node and everything else to Next.
- **Why not Next's rewrites.** A Next rewrite to another origin proxies the
  request through `httpxy` with `changeOrigin: true` (in Next's
  `proxy-request.js`), which replaces the `Host` header with the target's and
  sends the original in `x-forwarded-host`. The Node refuses a `/panel/`
  request whose `Host` is not the configured origin, so the app uses no
  rewrites.

## Static export

A shell (the desktop app now, the mobile app later) hosts the same UI as local
content: a static export of this app (D-378, D-381). The contract the shells
build against:

| What        | Contract                                                                                                                                                                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Command     | `pnpm turbo run build:export --filter=@maiaos/web`, which builds the packages it imports first. It sets `MAIA_WEB_OUTPUT=export`; `build` stays the standalone server, unchanged                                                                                                                                                                        |
| Output      | `apps/web/out/`. No base path; assets are absolute under `/_next/static/`. No trailing slash: a page is `<path>.html`                                                                                                                                                                                                                                   |
| Shell entry | `out/index.html` and `out/preview.html`, the same client route tree. `/` opens `/preview` on the client                                                                                                                                                                                                                                                 |
| Other pages | `out/preview/sign-in.html`, `out/sessions.html`, `out/updates.html` and the later pages, each `<path>.html`                                                                                                                                                                                                                                             |
| Host rule   | A path that names a file serves it; then `<path>.html`; then `<path>/index.html`; then `out/index.html`                                                                                                                                                                                                                                                 |
| Node        | The page reaches the Node only through the host seam (`src/host`): over HTTP to the page's origin in a browser, through the shell's bridge in a shell                                                                                                                                                                                                   |
| Headers     | The export sends none. A shell owns its policy; a browser host sends the ones [Content policy](#content-policy) lists, and `FRAME_HEADERS` (`src/html-preview/protocol/policy.ts`) on `/html-preview/frame.html`. A host that sends only the app-wide rule gives that file `frame-ancestors 'none'`, so the preview shows as unavailable: it fails safe |

**One client route tree.** Every `/preview` screen renders from one page:
`app/preview/[[...path]]/page.tsx` renders the frame and `src/screens`, which
reads the screen from the address (`screenOf`, over the frame's
`routeOfSegments`). A move inside the tree changes the address with the History
API (`src/preview-shell/navigation`), and Next keeps `usePathname` and
`useSearchParams` in step without asking a server for the next page. So the
export holds the tree in one file, the standalone server answers any deep
`/preview` path with that same page (a rewrite in `next.config.ts`; the page
sets `dynamicParams = false`, so the server renders and caches `/preview`
alone, never one page per address), and the two hosts share every URL: ids
stay in the path.

- **Hydrating on another path.** A host serves `out/index.html` for a deep
  path. The page first renders the path it was built for, then the address's
  own once hydrated (`useShellPath`), so React never meets two different
  trees. `/` renders nothing until hydrated, then opens `/preview` (a new
  page when the address holds a fragment, such as a `#code=`, which it
  keeps with the query) or the screen the address names.
- **A goal's drawer** over the page that opened it is client state
  (`src/screens/screen-of/goal-backdrop.ts`); a goal's address loaded directly shows its
  full page, as the intercepting route did.
- **Settings' "There is no such section"**, each screen's document title and
  each screen's error boundary are client-side too.
- **A missing chunk** never reads as a route: the tree is chosen from the
  document's address alone, never from a script's URL, and `/_next/` is never
  a screen.
- `scripts/front/export-shape.test.ts` fails on any route that needs a server at run
  time (a route handler, an intercepting route or slot, a server read of the
  request, a server redirect, an on-demand 404, or a dynamic page without its
  static params), on an export config that keeps headers, and on a form the
  browser would submit itself (a shell's policy sets `form-action 'none'`).
- The end-to-end smoke `e2e/export/export.spec.ts` serves `out/` with a small
  static server that applies the host rule and runs the shell against a test
  Node.

## Nodes

A browser tab reaches one Node: the one behind the origin that served it.
A shell can reach more than one, and the page holds a current Node in the
connection layer (`src/connection/nodes`):

- **A Node entry** (`NodeEntry`) has a key, a label, `live` (the Node sends
  the page its changes) and `reachable`, and a `route`: how the host reaches
  it. The route has one kind today, `{ kind: "shell", target }`, where
  `target` is `local` or `remote:<name>` and the shell resolves the name
  (`node.remote.list` on its own Node). A later slice adds an HTTPS origin
  with its own pairing as a second kind.
- **The seam** is the host's `open(entry)` and its Node list. In a shell,
  `src/host/context/shell-page.ts` lists `local` plus every registered remote Node
  but a removed one (`shellNodesOf`), and opens each with
  `makeShellConnection(bridge, target)` in its own runtime; it reads the
  route, and nothing else does. `NodeSwitch` makes a Node's page once and
  reuses it at the next pick.
- **The page** (`HostPage.nodes`) carries the current entry, the list and
  `select`. `HostProvider` and `PageHost` key their tree by the current
  Node, so a pick mounts every read again against that Node. The frame gets
  `NodeSwitchView` (`src/preview-shell/node-switch`), which holds no route:
  Workspace Home's Machine field, the failed page's Machine field and New
  Session's Run on field render it (never the rail), and
  `src/shell-data/nodes` fills it with the list and, while New Session is
  open, `session.placement.show` on the current Node.
- **Remote Nodes poll.** The shell relays the local Node's changes alone, so
  a remote Node's feed opens no stream: one poll wakes every read 3 s apart,
  shown or hidden, after the Node answers its instance read, which backs off
  while it does not (`changes.ts`, `UNSTREAMED_EVERY`); the field says so. A remote Node the shell cannot
  reach fails its reads as `offline`, and the frame shows that state.
- **Not yet.** The pick does not survive a reload, the browser host offers
  no switch, and nothing lists Sessions of every Node at once.

## Serve and update without downtime

Two systemd user units of the operator account (lingering on) and one command
serve the app and swap it for a new release with no failed request
([D-310](https://maia-os.vllnt.com/en/docs/decisions#d-310),
[D-311](https://maia-os.vllnt.com/en/docs/decisions#d-311)). They replace the
single `maia-web.service` that served Next on 4380: stop and disable that unit
before you install these.

| File                                                               | What it is                                                                                                                               |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| [`deploy/maia-web@.service`](./deploy/maia-web@.service)           | The template unit: instance `blue` runs a release's standalone server on 4381, `green` on 4382; the hardening lines of the old unit stay |
| [`deploy/maia-web-front.service`](./deploy/maia-web-front.service) | The front proxy on 4380                                                                                                                  |
| `maia-web-front`, `maia-web-swap`                                  | The two programs, bundled by `pnpm --filter @maiaos/web bundle:serve` into `dist/serve/` with no dependency beside them                  |

**A release** is an unpacked, digest-checked folder: the contents of
`.next/standalone` (so `apps/web/server.js` and its `node_modules`, and the
browser assets that `pnpm build` copies) plus `maia-web.release.json`, which
holds `{"version": "<version>"}` (letters, digits and `.+_-`). Nothing in the
swap deletes a release folder.

A release folder comes from a canary GitHub release: its file
`maia-web-<version>.tgz` holds the folder below one top folder, `package/`, so
unpack it with the first path segment stripped
(`tar -xzf maia-web-<version>.tgz --strip-components=1 -C <folder>`). The file
`maia-web.release.digest.json` names the archive's size and SHA-256, and the
same file sits in the Node package at `dist/bin/`, which npm signs. To make the
same archive from a local build, run
`node scripts/release/publish/web-release.mjs pack --standalone apps/web/.next/standalone --version <version> --directory <out>`.

**The state folder** is `~/.maia/web-state` (`MAIA_WEB_STATE` moves it for the
programs; a unit cannot read that variable, so a moved folder needs a drop-in
that sets `WorkingDirectory=` too):

| Path                          | Holds                                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `upstream.json`               | The live colour, its release and version, and the release that was live before it. The proxy reads it on every request; the swap replaces it with one rename |
| `colors/blue`, `colors/green` | A link to the release each colour runs; a unit's `WorkingDirectory` goes through it                                                                          |
| `swap.lock`                   | The swap's own lock                                                                                                                                          |

**Install once**, as the operator account:

```sh
pnpm --filter @maiaos/web bundle:serve
install -m 755 apps/web/dist/serve/maia-web-front apps/web/dist/serve/maia-web-swap ~/.local/bin/
sed 's/<node-port>/<the Node loopback port>/' apps/web/deploy/maia-web-front.service > ~/.config/systemd/user/maia-web-front.service
cp apps/web/deploy/maia-web@.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now maia-web-front.service
maia-web-swap /path/to/release        # the first release: starts blue
```

**`maia-web-swap <release-dir>`** takes an absolute path. It exits 0 once the
new colour passes its health check (an HTTP GET of `/sessions` with a
3 s limit per try, for up to 40 s), the proxy's upstream points at it and the
old colour has stopped. The old colour keeps answering for 5 s after the
switch, so a request that began on it finishes (Next's server exits at once on
SIGTERM). A release that is live already exits 0 and changes nothing. Any other
outcome leaves the old colour live and the new one stopped:

| Exit | Meaning                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------- |
| 0    | Swapped, or already live                                                                          |
| 1    | Failed: not a release, a unit or the health check failed, or the swap ran out of time             |
| 2    | Usage: no argument, two, a relative path, or a path with a control character                      |
| 75   | Busy: another swap holds `swap.lock` (a lock of a dead process or older than 150 s is taken over) |

Standard output carries `key=value` lines and nothing else (the reasons go to
standard error and name no secret):

```text
version=2.0.0
color=green
previous=/releases/1.0.0
```

`maia-web-swap --status` prints the same keys for the live colour without a
change (empty values before the first swap). The command ends by itself within
120 s, uses `systemctl --user` alone (no `sudo`) and never touches the Node. A
colour that crashed stays `failed` and systemd refuses to restart it for five
minutes; the swap clears that before it starts a colour.

**The Node is not blue/green.** One Node process owns the state. While it
restarts, the proxy holds each `/panel/` request (and upgrade) for up to 30 s
and answers it when the Node's port takes connections again; after 30 s it
answers 503 with `Retry-After: 5`. At most 256 requests wait at once, and a
client that gives up frees its place. Every other path never waits on the Node.

**The Node's loopback port is fixed configuration** of the proxy
(`MAIA_WEB_NODE_PORT` in `maia-web-front.service`; the proxy exits 78 without
it and systemd does not restart it). The Node picks its port once, from the
OS's range for outgoing connections (32768–60999 on Linux), keeps it in the
owner-only `loopback-port` file of its profile's state folder, and binds the
same port at each restart. It takes a new port only on its first start or when
another program holds the old one (it then logs `maia.node.origin_changed`),
and the proxy must be told. To keep the port out of that range and out of
that risk, pin it once before the Node's first start: write a port from 1024
to 32767, outside the checkouts' blocks (20000–29999), such as `31500`, into
that `loopback-port` file (mode 0600), and use the same number in the unit.

## Run

The ports come from the checkout's port block, so parallel worktrees never
share one (see [Ports](../../docs/contributing/development.mdx#ports)).
To run it in the background, run `pnpm --silent dev:web start --json --node http://127.0.0.1:<node-port>` from the repository root and `pnpm dev:web stop` after
([Run the web app](../../docs/contributing/development.mdx#run-the-web-app)); its state is `.maia/dev/web.json`.
Without `--node` it starts Next alone, and no browser signs in.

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

To see a screen in a state the Node seldom gives, add `?mock=<fixture>` to
any page's address. The development front, and the shell specs' front,
lay that fixture over the Node's answers until a page loads without
`?mock=` (`src/connection/fixtures`):

- `offline`: every Node request and socket drops.
- `refused`: the Node refuses every operation (`role_denied`).
- `reader`: reads pass; every write is refused (`role_denied`).
- `rate-limited`: reads pass; every write is turned away as saturated.

A served build, the static export and its specs ignore `?mock=`.

With no Node of your own, start a sample one: the e2e test Node under a
fresh root, with the stand-in Codex driver and the e2e sample Projects and
Sessions, already set for the front's origin. Build the Node and the CLI
first (`pnpm --filter "@maiaos/node..." --filter "@maiaos/cli..." build`).

```sh
pnpm --filter @maiaos/web dev:sample-node   # prints the `dev` command and a sign-in link
pnpm --filter @maiaos/web dev:sample-node --public https://<host>:<port>   # behind a TLS proxy
```

`kill -USR2 <pid>` prints a new sign-in link (a code works once); Ctrl+C
stops the Node and removes its root.

```sh
pnpm --filter @maiaos/web build   # next build, then copies the browser assets into .next/standalone
pnpm --filter @maiaos/web start   # node .next/standalone/apps/web/server.js on 127.0.0.1:4381 (PORT and HOSTNAME override)
```

## Sign-in

The same as the panel's: the code of `maia panel open` goes to
`POST /panel/session` once. The app removes a `#code=` fragment from the
address before its first request. The printed link opens `/`, which loads
`/preview` as a new page with its query and fragment, and the page there
redeems the code. A move inside the page would not do: the router writes the
address it moved to back once the page renders the move, and the code with
it. The Node sets the HttpOnly,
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
`frame-src 'self'`; `object-src 'none'`; `base-uri 'self'`;
`form-action 'self'`; `frame-ancestors 'none'`; plus
`Referrer-Policy: no-referrer`, HSTS, COOP, `X-Content-Type-Options`,
`X-Frame-Options` and `Permissions-Policy`. One path gets a policy of its own:
the preview frame's document, below.

`script-src` and `style-src` carry `'unsafe-inline'`, and no `'unsafe-eval'`
in production (development adds it for hot reload). A Next page needs inline
scripts for its streamed payload and for the theme script. The alternative, a
nonce, needs a per-request proxy and dynamic rendering of every page, which
gives up the prerendered pages this app serves. Moving to nonces is a
decision for a slice that already renders per request.

### HTML an agent writes

A fenced `html` block in a message, or one that only looks like HTML (`htm`,
`xhtml`, or no language over a whole document), shows as a preview
(`src/html-preview`) with a toggle between its source and the page it makes,
Copy, a tab of its own and full screen. Every preview starts on its source,
in a tool's output and in the agent's own text alike, and runs only once a
person opens the page (D-442): the frame's policy does not hold WebRTC (see
below), and a tool can return a page a third party wrote. Agent output
outside a fence is still text: the app's own pages never take agent HTML
into their document.

The page runs in one place, a frame the app controls:

- **Opaque origin.** The frame is `<iframe sandbox="allow-scripts">`, without
  `allow-same-origin`. Its document cannot read the app's cookies, storage,
  tokens or DOM, and it gets no `allow-top-navigation`, `allow-popups`,
  `allow-forms` or `allow-modals`.
- **A static document, not `srcdoc`, in the app's page.** The frame loads
  `/html-preview/frame.html`, the same bytes for every preview, and the page
  sends it the HTML by `postMessage`. A `srcdoc` or `blob:` frame made by the
  app's page would inherit that page's policy: under this app's policy its
  scripts could send requests to the Node's origin, and under a policy of
  `script-src 'self'` they would not run at all. The document is a file,
  `public/html-preview/frame.html`, so the standalone server and the static
  export serve it alike (an export holds no route handler). It is written
  from `FRAME_DOCUMENT` (`src/html-preview/protocol/document.ts`), and
  `document.test.ts` fails when the two differ; `pnpm test -u` rewrites it.
- **Its own policy.** `next.config.ts` sends that one path
  `default-src 'none'`, `connect-src 'none'`, inline scripts and styles only,
  images, media and fonts as `data:` or `blob:` only, `frame-src 'none'`,
  `form-action 'none'`, `frame-ancestors 'self'` and `sandbox allow-scripts`,
  with `X-Frame-Options: SAMEORIGIN` and the app's other headers (Next's
  `headers()` covers `public` files). The document repeats the content rules
  in a `<meta>`, and its script starts only with an opaque origin, so a host
  that serves it without the headers shows nothing instead of running it
  unsandboxed. The two rules a `<meta>` cannot carry, `frame-ancestors` and
  `sandbox`, are the export host's to send, as are its other headers: the
  frame element's own `sandbox` attribute still gives the document an opaque
  origin in the app's pages.
- **The page in a frame of its own.** The frame document does not write the
  HTML over itself. It puts the HTML in a second sandboxed frame
  (`srcdoc`, `sandbox="allow-scripts"`), which inherits the frame document's
  policy, not the app's. So no `fetch`, socket, beacon, remote script or
  remote image leaves the page (WebRTC aside, see below), and the frame
  document's `frame-src 'none'`
  governs where the page's frame may go: nowhere. A page that sends its frame
  to an address (`location.href = "https://…/?d=…"`, a refresh, a link) makes
  no request to that address, on this app's origin or any other, whether or
  not the host sends this app's headers.
- **A page that leaves gives way to its source.** The frame document tells
  the page when the policy stops a move of the page's frame, and when that
  frame loads a second document. The page also counts the loads of its own
  frame element: the frame document loads once, so a second load means
  another document took the frame. In each case the frame goes out of the
  page and the source shows with a note. A page that reloads itself, or
  writes itself anew with `document.open()` after it loaded, counts as
  leaving too.
- **Messages.** The page accepts three message shapes, and only from the
  frame document's own window: that the frame is ready, that its page left,
  and the page's height, which is kept between 64 and 480 pixels (every page
  starts with a doctype, so a fragment lays out in standards mode and is as
  tall as its content, not as tall as the frame). The frame document is sent
  a request to say it is ready and then the HTML, once, and nothing else. Its
  origin is opaque, so those messages name no target origin. The previewed
  page cannot speak to the app as the frame document: its window is another
  one.
- **A tab of its own** is the app's page `/html-preview` holding the same
  sandboxed frame. It asks the page that opened it for the HTML, and both
  sides check the window and the app's origin. No `blob:` or `data:` address
  is ever opened: such an address would run on the app's origin.

What an opened page can still do:

- **Send data over WebRTC.** No content policy rule governs WebRTC, and a
  sandboxed frame keeps it. A page that opens an `RTCPeerConnection` to a
  STUN or TURN address it names sends UDP packets there, and can carry data
  out in them. The escape suite shows it: a page aimed at a STUN listener
  on loopback reaches it once opened. That is why every preview waits for a
  person's click. Stripping the API from the page would not hold: the page
  runs first in its own frame and can get it back. Whether a
  `<link rel="dns-prefetch">` makes a DNS lookup was not observed: this
  Chromium's network log shows no prefetch even for a page under no policy.
- **Spend the tab's processor.** A page that loops forever stops the tab in
  a browser that runs the frame in the page's own process. A mobile shell's
  web view runs the frame in the app's process, so the same limit applies
  there when a shell offers the preview.

What was measured, and where: `e2e/shell/html-preview-pages/html-preview/sandbox.spec.ts` is the escape
suite, in Chromium at four widths against the standalone server, and
`e2e/export/export.spec.ts` repeats the navigation cases on the static export,
whose host sends no header. Each claim above is a check there: pages that
send their frame to the Node and to another origin (at once, after a moment
and by a refresh) reach neither. No other browser engine ran these checks.
If one let a sandboxed page move the frame around it, this app's own
`frame-src 'self'` would still hold that frame to the app's origin, where the
request is a cross-site `GET` without the session cookie
(`SameSite=Strict`), and the count of loads would take the frame out of the
page. CI does not run either suite yet (it runs the `@maiaos/client` browser
suite; HTML-2a adds them); run them with
`pnpm --filter @maiaos/web test:e2e` and `test:e2e:export`.

A written `.html` file is not previewed yet: the transcript carries the
file's path and not its content, and the client reads no file on its own.
A host whose policy lets no frame load (the desktop shell today,
`frame-src 'none'`) shows the source and says the live preview is not
offered there.

## Layout

| Path                | Responsibility                                                                                                              |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `app/`              | Routes only, plus `theme.css`: the layout, `/` (the shell entry), `/preview`'s one page, Sessions, Updates, and later pages |
| `src/screens`       | The `/preview` app: the frame's providers and the screen each address names, one client route tree                          |
| `src/slots`         | The shell's slots: where each protocol slot sits, the registry seam that fills it, and the check against the protocol list  |
| `src/connection`    | The transport, one read boundary and one write boundary: Effect services over `@maiaos/sdk/browser`                         |
| `src/host`          | The host provider, the sign-in state, the polling resource and the command state                                            |
| `src/sign-in`       | The "Sign in again" notice, its field and the gate                                                                          |
| `src/shell`         | The providers, the app shell and the later-slice page                                                                       |
| `src/sidebar`       | The sidebar: the PROJECTS tree, the operations rows and the footer                                                          |
| `src/tree`          | The sidebar's tree as data: Projects, sub-sessions, marks and ages                                                          |
| `src/top-bar`       | The 40 px bar, the breadcrumb and the right-pane toggle                                                                     |
| `src/workbench`     | The centre: the Sessions page that joins the panes, and the right pane's open state                                         |
| `src/stream`        | One Session's transcript and running turn, and the transcript view                                                          |
| `src/html-preview`  | HTML an agent wrote, live: the sandboxed frame, its static document and policy, and the preview's tab                       |
| `src/composer`      | The composer: its field, the harness line, Send, and the queue, steer and send commands                                     |
| `src/threads`       | The right pane: Threads, Details and the Rename, Stop and Archive commands                                                  |
| `src/new-session`   | The New Session dialog: its form, its state and the command that starts a Session with its first turn                       |
| `src/session-state` | Pure Session logic: buckets, marks, the major Session, threads and ages                                                     |
| `src/sessions`      | The Sessions read, shared by the panes, and the Session the address names                                                   |
| `src/projects`      | The Projects read and the active Project                                                                                    |
| `src/updater`       | The updater: its reads and retries, the display lines, the policy, pause and rollback commands                              |
| `src/updates`       | The Updates page: Version, Available, Policy, State and Actions, and the rollback dialog                                    |
| `src/navigation`    | The places, addresses and breadcrumb as data                                                                                |
| `src/node-status`   | The connection status, read from `node.status`                                                                              |
| `src/rows`          | The disabled row and icon button for what a later version builds                                                            |
| `src/overlay`       | The tap target that shuts a sheet on a narrow screen                                                                        |
| `src/testing`       | Fixtures and the fake page for unit tests (never shipped)                                                                   |
| `scripts/`          | The dev front, command and port block, the copy lint, surface map and standalone copy step                                  |
| `scripts/serve/`    | The serving programs: front proxy, `maia-web-swap`, their shared forwarding, state, lock and tests                          |
| `deploy/`           | The systemd user units of the colours and the front proxy                                                                   |
| `e2e/`              | The Playwright specs, the seeded fixtures and their test Node (never shipped)                                               |

### Theme

`app/theme.css` overrides the `@vllnt/ui` variables after the library's
stylesheet loads, so the library's components pick up the layout without a
fork: a system monospace stack, 6 px surfaces and 4 px controls, no shadows,
and a dark palette of near-black greys with a 1 px hairline. It adds four
roles, which `config/tailwind.config.ts` names as colours: `sidebar`, `pill`,
`pill-border` and `composer-border`. The `.code-pill` class styles the branch
badge. Components use these tokens and the library's; no component holds a
colour literal. Muted text is `#8A8A8A` on dark because
`#737373` is 3.7:1 on the active row, under the 4.5:1 that WCAG AA asks for.

### Slots

The shell takes its slots from the protocol's static slot list
(`UI_SPEC_CATALOG.slots`). `src/slots` places every slot and says whether
it holds one feature or several; each place renders `<ShellSlot id=…>`
with its props, and `src/screens/preview-app/slot-registry.tsx` names the features
that fill each slot today: the screen (`navigation.page`), the Settings
section (`settings.page`), the Session pane (`panel.session`), the Task
drawer (`panel.task`), the launcher (`palette.command`) and the goal chip
(`composer.chip`). The registry is a static table, so registering has no
side effect. `src/screens/preview-app/slot-registry.test.ts` fails when a protocol slot
has no placement, when the shell places, renders or fills a slot the list
does not hold, or when two features claim a single-occupancy slot.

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
pnpm --filter @maiaos/web exec playwright test --config config/playwright.config.ts --workers=1   # or: pnpm --filter @maiaos/web test:e2e
```

The latency spec counts the reads a page left open asks of the Node on every
run. Its wall-clock budgets (the first data within 2 s, the reads' p95) hold
on a quiet host alone, so they run only on request:

```sh
pnpm --filter @maiaos/web test:e2e:timing
```

The static export's smoke builds the export and serves `out/` as a shell
does, with no app server:

```sh
pnpm --filter @maiaos/web test:e2e:export
```

`e2e/stack/stack.ts` starts `services/node/dist/bin/maia-node.mjs` in test mode in a
fresh temporary root with `panel_origin` set to the front's origin, registers
two Projects and creates ten Sessions through the SDK (`e2e/seed/seed.ts`), runs
Next (the standalone server) and the front, and signs in with the link that
the built `maia panel open --origin <front> --json` prints.

- `e2e/new-session/shell.spec.ts`: sign-in with the printed code and the pasted link, the
  Node status, the rows and icons that wait for a later version, the layout at
  each size, and sign out.
- `e2e/new-session/panes.spec.ts`: the tree with marks and ages, a Project opening on its
  major Session, Threads with its counts, a thread opening as `#project ›
title`, the right-pane toggle, Details, the confirmations, the composer
  states and Rename that survives a reload. It also takes the screenshots.
- `e2e/new-session/new-session.spec.ts`: New Session from the header's "+" with the
  keyboard and from a row's "+", a refused create that keeps the input and
  gives focus back, a refused start that says the Session exists, links to it
  and makes no second one on Retry (the spec counts the Node's Sessions), and
  the selector without the harness list. It takes the dialog's screenshots
  (empty, filled, refused, Session exists).
- `e2e/new-session/session-start.spec.ts`: on a Node that runs a stand-in Codex, Start
  Session with a first message, the step shown while `session.start` waits,
  and the Session open in the centre with its first turn and the answer. It
  takes the screenshots of the running step and the landed Session.
- `e2e/updates.spec.ts`: Updates from the Node row, the version and the state,
  the channel, the running version, a release to install and "Up to date",
  each policy set and kept across a reload, the conflict of a stale revision,
  a pause with a reason that wins over the policy and the resume, a rollback
  preview, its confirmation dialog and its receipt, and "Node restarting" with
  the recovery that needs no reload.

All run at 1440x900 and 390x844. Each test checks zero console errors and
zero axe violations, in dark and in light. The screenshots go to
`WEB_SHOTS_DIR`, or to `.artifacts/web`, which Git ignores, as does the
Playwright output (`.artifacts/playwright/web`).

**What is real and what is laid over.** The test Node of every spec but one
starts no process, so every Session it holds is an idle record. The projects,
the Sessions, their titles and revisions, and every command (Rename above all)
are the Node's own.
`e2e/codex/faked.ts` lays the rest over what the page reads, so the panes show every
state: the status, age, harness, model, effort and worktree of each Session in
`session.list`, and the transcript and the running turn (`session.history.read`
and `turn.queue.list`). Nothing else is changed, and every command reaches the
Node.

The session-start spec starts its own test Node with a stand-in for the Codex
app-server (`e2e/codex/codex-driver.ts`), through the Node's test hooks
(`MAIA_NODE_TEST_CODEX_EXECUTABLE` and its digest and version). `e2e/codex/codex.ts`
then applies the Codex integration, creates a Connection and grants it to the
two Projects through the SDK, as a person does once. The Session, its start,
its first turn and the transcript the centre shows are the Node's own. The
spec changes one thing on the way: the page's `session.create` names the
harness `codex`, and the spec writes the executor kind `codex-cli` in its
place (see [Limits](#limits)).

The Updates spec lays nothing over `node.update.*`. `e2e/flows/updater.ts` writes
the updater's files (its pause flag and `update-state.json`, with the release
its last run found) into the test Node's state home before each test and
removes the policy file, and the Node reads them: the version, the check, the
policy (the Node writes its file), the state, the pause and the rollback are
its own. The running version is the test Node's own. The spec touches the
page's request boundary twice: the outage, by answering `/panel/` with the
front's gateway page for a few seconds, because the test Node cannot go down
while it serves the page; and the conflict, by holding the page's
`node.update.policy.get` reads while another client sets the policy through
the Node, then letting them through, so the stale revision is certain. It uses
the same `session.list` overlay as the other specs.

## Limits

- A Session with no harness chosen runs the Node's own agent, which needs one
  default provider pool. On a Node without one, `session.start` fails
  ("Exactly one default Maia provider pool is required."), and the dialog
  shows it with the Session that exists.
- The harness ids of `harness.installed.list` (such as `codex`) are not the
  executor kinds `session.create` takes (such as `codex-cli`), and the Node
  refuses one it does not know; no read maps one to the other yet. A harness
  chosen in the dialog therefore fails at `session.create` today, with the
  Node's words.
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
  show none of them and make nothing up. The Node has no model list. The
  harness of a Session changes through a switch, as a fork goes: the Node's
  preview, the person's confirmation, then the SDK's `handOffToSuccessor`
  starts the new Session, which waits idle until its first message carries
  the conversation, the flow the CLI runs. The
  harness ids of `harness.installed.list` can differ from the executor kind
  a record carries for the same harness, so the selector lists what the Node
  found and adds the harness of the record when it is missing.
- The Node answers `harness.installed.list` with `role_denied` to a panel
  session, because the operation has no feature registry entry that gives it
  a role. The selector then shows the harness, model and effort of the
  record alone, and the browser logs the refusal as a console error. The
  operation needs a registry entry with a read risk.
- `node.update.show` lists the records of the updater on the Node's machine,
  not the Nodes the app is connected to, and a record carries no channel, no
  profile and no transport. The page lists every record and names no channel.
  The sidebar shows a version only when the updater lists exactly one record,
  because it cannot tell which record is the connected Node; with two or more
  it shows none and makes no guess.
- The policy belongs to the machine's updater, like the pause, so the control
  appears in each Node's group and sets the one policy. The page takes the
  pause from `node.update.show`, which State and Actions read, not from the
  check's copy of it.
- Installing a release (`node.update.apply.preview` and `.confirm`) is not on
  this page yet.
- Updater records match a Node by transport, install root and profile, and
  Pause and Resume hold the whole updater: the pause button appears in each
  Node's group but it acts on every Node.
- `AlertTitle` in `@vllnt/ui` is a fixed level-five heading, which skips the
  page's outline (axe `heading-order`), so the Updates alerts put their title
  in a semibold description line. The library also has no dismissible alert
  (the receipt and error use a ghost Button inside the Alert).
  `SegmentedControl` takes the toggle group's `disabled`, which the Policy
  control uses while a change is in flight.
- The app's own sidebar, top bar, panes and composer are plain markup over
  `@vllnt/ui` pieces, because the library's versions do not fit the layout:
  `Sidebar` is link-only (no disabled, nested, footer or status rows);
  `TopBar` is a 56 px upper-case row; `WorkspaceSwitcher` is a row of pills,
  not a compact dropdown; `AIChatInput` bakes in its radius, shadow and field
  height and has no compact variant; `StatusIndicator` uses palette literals
  (the app uses `statusDotVariants`); `ThemeToggle` takes no `className`; and
  the theme menu closes when the pointer leaves it, not when a theme is
  chosen.
