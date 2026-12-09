# Maia Desktop (`@maiaos/desktop`)

The Maia OS desktop app: a Tauri v2 shell that hosts the web app's static
export (`apps/web`), the same UI the browser shows, so
you can watch and steer your swarm of AI coding agents (Claude Code and Codex
workers) on the same Maia Node state that the CLI uses.

> **Status:** source candidate, macOS first and Linux second. It is not
> signed or release-qualified. An unsigned local `.app` can be built for
> dogfooding; it carries a Maia Node and installs and starts it on first open.

Desktop is a projection: it renders Node state and submits operations through
`@maiaos/sdk` and a narrow native bridge; it never owns Projects, Sessions,
credentials or durable state. Use it next to the CLI to see Sessions live, read
results and answer questions.

## Run it

You need the repository prerequisites and a Node: either a running one
(`pnpm dev:node` in a dev worktree; see the
[quick start](../../README.md#quick-start)) or, in a development build, a
`maia-node` Desktop may start (see [Node lifecycle](#node-lifecycle)). A dev worktree's Node uses the
worktree's own profile, so pass it as the shared profile setting the CLI reads:
`MAIA_PROFILE=<profile>`.

```sh
pnpm dev:setup
pnpm dev:doctor
pnpm dev:desktop
```

`pnpm dev:desktop` builds the web export, waits for that build, and runs Tauri
on it with `--no-dev-server`: no development server or listener runs, and the
window trusts no development origin. It runs with the Dev icons under the
worktree's own identity (`Maia Dev (<name>)`,
`dev.maia.desktop.worktree.<profile>`) and serves the linked worktree's dev
profile and Maia home, never your default-profile Node, so run
`pnpm dev:node` there for a Node to reach. Each worktree has its own
identity, data folder, database and lock, so two worktrees run their dev
apps side by side, beside an installed Stable, Nightly or Dev app. The main checkout refuses: run it in a worktree from
`pnpm dev:worktree create <name>`. To enable voice, store the
gateway key in the login store with `maia login` (in a dev worktree,
`pnpm maia login`, which signs in to that worktree's Maia home). Desktop reads
the key from `auth.json` in the Maia home and from nowhere else. Without the key,
text works and microphone startup fails closed.

## Commands

| Command                                       | What it does                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------ |
| `pnpm dev:desktop`                            | Tauri in development, on the built web export                                        |
| `pnpm test:desktop`                           | Build the web export and run its export journeys headlessly                          |
| `pnpm test:desktop:headed`                    | Interactive diagnosis; only with explicit authorization                              |
| `pnpm build:desktop`                          | Unsigned, unbundled native development executable                                    |
| `pnpm --filter @maiaos/desktop build:app`     | Unsigned local `Maia.app` for dogfooding (macOS)                                     |
| `pnpm --filter @maiaos/desktop build:nightly` | `Maia Nightly.app` and `maia-nightly-macos-arm64.dmg`, ad-hoc signed (Apple silicon) |
| `pnpm --filter @maiaos/desktop build:stable`  | `Maia.app` and `maia-stable-macos-arm64.dmg`, the Stable identity (no release yet)   |
| `pnpm check:desktop`                          | Configuration and security tests, Rust format, Clippy, tests, build                  |

## Key concepts

- **Local content only.** The single window loads the repository-built web
  export, `apps/web/out` (`pnpm build:renderer`, which builds the workspace
  packages it reads first); no remote document is configured. A strict content
  security policy allows only local transports and the exact Vercel AI Gateway
  WebSocket.
- **Narrow native bridge.** 22 Tauri commands (`node_request`,
  `node_cancel`, `node_status`, `node_lifecycle_status`,
  `node_lifecycle_start`, [`shell_capabilities`](#node-lifecycle),
  `observation_subscribe`, `observation_cancel`,
  `session_attach`, `session_detach`, `voice_realtime_token`,
  `microphone_permission`, the three [dictation](#dictation) commands,
  [`folder_pick`](#folder-chooser), the three [update](#updates) commands
  `shell_update_status`, `page_busy_set` and `shell_update_apply`,
  [`shell_menu_bind`](#menu-bar-macos), [`shell_badge_set`](#app-badge),
  and `shell_ready`, which only writes a ready record when a self-update
  follower launched the app) and no plugins. The web renderer calls sixteen
  of them, all named in `packages/sdk/src/shell`: everything but
  `node_status`, `voice_realtime_token`, `microphone_permission` and
  dictation, which it does not use yet. The SDK also names `shell_pair` and `shell_unpair`,
  which only a shell that pairs with its Node (the phone) offers.
  `node_request` admits only the 208 operations whose protocol feature
  descriptor has `desktop: "reviewed-renderer-local-node"`; Rust keeps that
  allowlist with each risk class in `src-tauri/src/node_methods.rs`, and
  the registry parity check in `pnpm test:tooling` fails when it drifts from the
  descriptors. Rust also enforces the exact SDK envelope, no `invocation` key
  anywhere, no `parent` claim on `session.resume` (only the SDK's supervised
  resume path sends one), 512 KiB and 16 levels of nesting, a 30-second deadline and four
  concurrent requests per Node (sixteen overall); the Node validates the parameters. Every
  other method fails closed.
- **Native confirmation.** A `consequential` or `destructive` request
  (`agents.change.confirm`, `approval.respond`, `connection.gateway.create`,
  `connection.system.confirm`, `connection.upkeep.confirm`,
  `container.create.confirm`,
  `harness.install.confirm`, `harness.update.confirm`, `inbox.respond`,
  `interaction.respond`, `pr.merge.confirm`, `project.create.confirm`,
  `project.instructions.change.confirm`, `project.knowledge.remove.confirm`,
  `project.links.change.confirm`,
  `routine.create.confirm`, `routine.disable.confirm`, `routine.run.confirm`,
  `secret.set.confirm`, `session.adopt.confirm`,
  `session.background.cancel.confirm`, `session.command.confirm`,
  `session.fork.confirm`, `session.git.ship.confirm`,
  `session.pause.confirm`, `session.switch.confirm`,
  `terminal.create`, `terminal.session.close`, `terminal.session.signal`,
  `turn.queue.edit`, `turn.steer.confirm`, `voice.managed-turn.confirm`,
  `voice.pi.relay`, `webhooks.change.confirm`) opens a native macOS sheet
  before dispatch.
  Remembered approval text and previews are scoped to the
  exact Node registration; approval text also matches the approval ID and
  request digest. It shows the Node it goes to, the method, targets, revisions (at most eight of
  each, then a count), the Node-issued preview expiry when one was seen
  (matched by the preview's proof or preview ID), for an adoption what the
  Node previewed (executor and native session, working directory and its
  origin, Connection, liveness and whether you attested it ended), the
  command ID, a top-level text `name` in quotes (so padding shows; at most 160
  characters, then a count), a digest of the exact parameters and the
  parameters themselves. For `secret.set.confirm` it shows where the value
  goes (the origin and header, or nowhere), which Sessions may use it and
  the preview's expiry, and shows `secretValue` as `(hidden)`: the value is
  in neither the parameters nor the digest the sheet shows. For
  `connection.gateway.create` it shows the account's name, the base URL the
  Node sends the key and model requests to, that URL's host on a line of
  its own (whole, or cut from the start so the end of the domain shows),
  and where the key comes from: a variable it names, or `apiKey`, shown as
  `(hidden)` in the same way; a request with neither or both says the Node
  will refuse it. Rust refuses a gateway whose base URL's host, as a URL
  parser reads it, is not `localhost`, `127.0.0.0/8` or `[::1]` with
  `request_denied` before any sheet: the Desktop holds the operator's
  credential, which the Node's paired loopback rule does not hold to.
  Renderer text is bounded, and control and format characters and unusual
  whitespace are shown escaped. Approve has no keyboard shortcut and is
  disabled for 750 ms after the sheet appears, so only a deliberate click
  approves; Escape cancels. One sheet is open at a time, an unanswered sheet
  declines itself after 2 minutes, cancelling the request closes its sheet,
  and a new sheet waits 2 seconds after any decline. The renderer gets
  `confirmation_declined` or `confirmation_unavailable` and nothing is sent,
  so it can never confirm its own preview. Linux has no reviewed dialog yet,
  so these requests fail closed there.
- **What a compromised renderer can do.** By owner decision, sending a message
  (`turn.send`) and typing into a terminal (`terminal.input.write`) go
  straight to the Node, as from the CLI; their risk class stays consequential,
  and registry parity pins this exact two-method exemption in
  `node_methods.rs` ([D-076](https://maia-os.vllnt.com/en/docs/decisions#d-076)). Starting
  Sessions is not prompted either. A compromised renderer can therefore drive
  agents, but only within their executor sandbox and profile (S5, S18). It
  cannot get an unsandboxed shell without a sheet, because creating a
  terminal needs one. It can still type into an interactive terminal that
  already exists, once it takes the controller lease. The compensating
  controls are the content security policy (`script-src 'self'`, no remote
  scripts, no `unsafe-eval`) and agent output rendered as plain text or
  sanitized markdown with no raw HTML.
- **Live HTML is not offered here.** The web UI runs HTML an agent wrote in
  a sandboxed frame with an opaque origin
  ([content policy](../web/README.md#html-an-agent-writes)). This shell's
  policy keeps `frame-src 'none'`, so no frame loads and the UI shows the
  source instead. Two things stand between the shell and that preview, and
  neither is changed here. The frame's document needs a policy of its own
  (inline scripts, no network), but the shell applies its one policy to every
  asset it serves, under which the document would run nothing. And the bridge
  commands check the window (`is_trusted_renderer_window` reads the window's
  label and its top-level address), not the frame a call comes from, so
  "a frame in the main window cannot reach the bridge" is not proven in this
  code. Opening the preview here needs both, with a native test.
- **Credentials stay native.** The Rust process reads the Node's private
  descriptor and credential and adds the bearer itself; the renderer never
  sees them. Voice uses a short-lived Gateway client token minted natively.
- **Live state.** `observation_subscribe` relays the Node's `observe.events`
  WebSocket, which drives the live Session list; `session_attach` relays one
  Session's `session.attach` item stream (at most four at once, view-only)
  to the Session detail. Each relay takes its slot before it opens the Node
  socket, which must open within 10 seconds, so a request over the bound
  opens no socket. A cancel ends a socket still opening, and it sends no
  subscription. When a page starts loading or the window closes, Desktop
  ends every relay and every opening socket the page before it held. Each ended relay sends the
  page an end notice; after a navigation that notice reaches the new page,
  which never opened the relay, so the console can show Tauri's warning
  `Couldn't find callback id <id>`, at most once per relay the old page held.
  The answer to a command still in flight at the navigation, and the end of
  dictation's channel, print the same text. It is a console warning, not an
  error, and tests pin that the relays stop. A second console warning, Tauri's
  `IPC custom protocol failed, …`, shows at most once, on a page restored by
  Back from the back/forward cache that had a shell call in flight when it was
  hidden. That call's request fails on restore, so Tauri sends the call again,
  and that page's later calls, through its postMessage path. Desktop already
  closed that page's observations when the next page started loading, so none
  stays open on the Node. On one Mac, a restored page was seen to subscribe
  again on its own, once, except a page that showed this warning: in the one
  case observed, it held no observation until it loaded again. This is an
  observation, not a guarantee.
- **Secrets stay on this machine.** `secret.set.preview`,
  `secret.set.confirm` and `connection.gateway.create` go to the local Node
  alone: Rust refuses them for a `remote:<name>` target with
  `request_denied` before any sheet or bridge, so a value or gateway key
  never crosses SSH (D-356). The page offers the value or key field only
  where the shell's capability record says `secretEntry` and the page is the
  local Node's.
- **Remote Nodes.** `node_request` takes an optional `target`: `local`, or
  `remote:<name>` for a Node the local Node registered with `maia node install`
  ([D-088](https://maia-os.vllnt.com/en/docs/decisions#d-088)). Rust reads that Node's host,
  root, profile and launcher from the local Node's `node.remote.list`, never
  from the renderer, runs `/usr/bin/ssh` with the SDK's options (batch mode,
  a connection of its own, nothing forwarded, `SendEnv=-*`) and the same
  bridge command as `maia --node`, and speaks the protocol's bridge frames.
  The bridge to a Node opens on its first request, must greet as the
  registered profile within 30 seconds, closes after 5 idle minutes, is not
  reopened within 5 seconds of a failure and stops when Desktop quits. It
  also closes, ssh first, when a request frame is still unwritten at the
  request's deadline or a request is cancelled while its frame is written; a
  request whose frame may have been sent then reads as `outcome_unknown`. A
  consequential request to a remote Node gets the same sheet, which names the
  Node; after approval the registration must be unchanged. Desktop stores no
  remote credential: `maia-node bridge` on the host adds that Node's bearer.
  Failures reach the renderer as `node_connecting` or `node_unreachable` with
  ssh's last line. The bridge carries no observation stream yet, so the
  cockpit reloads a remote Node every 15 seconds. Desktop never adds a Node;
  the cockpit shows the `maia node install` command. A Node recorded with
  `maia node register` ([D-176](https://maia-os.vllnt.com/en/docs/decisions#d-176)) has no
  install root, so Desktop refuses it as an invalid record for now.

## Dictation

The microphone in the Session composer and the task dock turns speech into
draft text ([D-089](https://maia-os.vllnt.com/en/docs/decisions#d-089)). Press it, or
`mod+shift+D` in the field, to start; press it again to stop, or pause for 2
seconds; Escape cancels and keeps the draft as it was. The field shows the
words as you speak and takes no typing until the final text lands at the
caret. Nothing is sent: the text leaves through the dock's own send, exactly
like typed text. The `Auto`/`EN`/`FR` button picks the next session's
language (`auto` follows the system language).

- **On device only.** `native/macos_dictation.m` runs `SFSpeechRecognizer`
  with `requiresOnDeviceRecognition`; a language without a local model fails
  as `language_unsupported`, never through a server. Microphone buffers go
  to the recognizer and nowhere else; no audio is written, stored or sent.
- **Bridge.** `src/dictation_bridge.rs` admits `dictation_start(locale,
events)`, `dictation_finish` and `dictation_cancel` from the trusted main
  window, one session at a time, locales `auto`, `en-US` and `fr-FR`. Events
  on the Channel are `level` (0 to 1, about 15 per second), `partial` (the
  whole transcript so far), `ended` (`silence` or the 60-second `limit`),
  `final` and `error` (`permission_denied`, `no_microphone`,
  `engine_unavailable`, `language_unsupported`); text is cut at 4 KiB.
- **Permissions.** The first use asks for Speech Recognition and Microphone
  access. A denial shows a status under the dock and typing keeps working;
  allow Maia again in System Settings › Privacy & Security.
- **Run it as the app.** macOS reads the usage strings from the launching
  app's Info.plist, so dictation works only from the bundled `Maia.app`
  (`build:app` below). `pnpm dev:desktop` started from a terminal cannot
  dictate: macOS attributes the request to the terminal.
- **Live check.** An ignored test builds a small fixture app around the real
  shim, feeds it two `say` clips and compares them with the spike baseline
  (first partial about 550 ms, final about 50 ms after the audio, English and
  French exact). It asks once for Speech Recognition permission:

  ```sh
  MAIA_LIVE_DICTATION=1 cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml \
    dictation_live -- --ignored --nocapture
  tccutil reset SpeechRecognition dev.maia.desktop.dictation-fixture
  ```

## Folder chooser

The sidebar's New Project sheet adds a Git repository by its folder. On
the local Node's page, Desktop offers **Choose…** beside the path field:
`folder_pick` shows the system folder chooser (`NSOpenPanel`) as a sheet on
the trusted main window and answers `{ path }` with the chosen folder's
absolute path, or `{ path: null }` when the person cancels.

- **Folders only, no content.** The panel offers folders alone and Desktop
  reads nothing in them; the path goes to the page, which sends it to the
  Node in `project.register` after the person presses Add Project.
- **Bounded.** One chooser is open at a time (a second call is refused as
  `saturated`), it closes itself as a cancel after 5 minutes, and a path
  that is not absolute, has a control character or runs past the Node's
  4,096 characters is refused as `response_invalid`.
- **The local Node alone.** The page offers the chooser only on the page of
  the Node on this machine: a remote Node's page types the path on that
  machine. Linux has no reviewed chooser yet, answers
  `platform_unsupported`, and the page offers the path field alone.

## Menu bar (macOS)

Desktop replaces the default macOS menu bar with its own, built from the
page's command table (`COMMANDS` in `apps/web`), the table the launcher
and the shortcuts sheet read. Desktop holds no list of commands.

- **Before the page binds.** The bar holds the predefined items alone:
  the app menu (About, the system's own panel; Services; Hide; Quit),
  Edit (Undo, Redo, Cut, Copy, Paste, Select All, so text fields keep
  their keys), Window and Help with the documentation link.
- **When the page binds.** `shell_menu_bind` sends the commands each menu
  lists (Settings in the app menu; File's New items; View's toggles and
  the launcher; every Go page; Help's shortcuts) and opens a channel.
  Desktop rebuilds the bar and sends a clicked item's command id on that
  channel; the page runs it as its own menu would. A reload binds again.
- **Bounded.** At most 32 commands, ids of the page's form, labels of at
  most 64 characters without control characters, and no repeated id; any
  other input is refused as `bounds_exceeded`. Only a Cmd chord becomes a
  native shortcut, never on a key a predefined item holds (A, C, H, M, Q,
  V, W, X, Z).
- **The docs link** opens one fixed address through a native helper that
  takes no input.
- Linux keeps no menu bar, and the page draws none of its own: the
  page's launcher (Cmd/Ctrl+K) runs the commands of these menus. The
  focus moves keep their keys, and the Workspace switcher offers
  Personal.

## App badge

The Dock icon shows how many items need the person: the count the page
puts in front of its tab title, open Inbox items (approvals, questions,
secret requests, must-reads, failed and finished turns) and machine
health incidents. The page sends the count through `shell_badge_set`
each time it changes; Desktop keeps no count of its own.

- **Bounded.** A whole count from 0 to 9999; zero clears the badge, a
  larger count is refused as `bounds_exceeded`, and the SDK sends a
  larger one as 9999.
- **Core API only.** The badge uses the window's own badge call, with no
  plugin. Desktop shows no native OS notifications: those would need a
  notification plugin, which needs its own review.

## Updates

**Source candidate, with no update source yet.** The shell's own updates
sit behind one Rust interface, `UpdateSource` in
`src-tauri/src/shell_update.rs`, so the transport slots in later without a
change to the commands or the page. Until D-DU chooses the transport (the
Tauri updater plugin with signed artifacts, or a verified download of our
own), the app runs with a source that never has an update ready, and the
card never shows.

- **A source** answers whether a newer native shell is downloaded, verified
  and ready, and installs it for the next launch. It downloads and verifies
  in the background, never inside a command. It installs only an updater
  artifact whose signature verified against the public key in the app's
  config, and refuses any other. A failed install leaves the running app
  and its bundle as they were. An install runs on the blocking pool, never
  on an async worker.
- **`shell_update_status`** answers the record `readShellUpdateStatus`
  decodes: the loaded bundle's version and the ready update. There is no
  bundle store yet (ZU3a), so `pendingBundle` and `fallback` are `null`.
- **`page_busy_set`** records whether the page is busy. The shell counts
  the page as busy until it reports itself idle. The page counts as busy
  while an update is ready and the Node's `node.update.status` (D-410)
  reports a Session an update would interrupt (a running turn, an approval
  it waits for, a start or a stop) or does not answer. It reads the Node
  again right before each apply.
- **`shell_update_apply`** takes `{ when: "now" | "idle" }` and answers
  `{ outcome }`: `restarting` once the update is installed, `busy` for a
  `now` on a busy page (nothing changes), `waiting_for_idle` for an `idle`
  on a busy page, or `nothing_ready`. A shell waiting for idle installs
  and restarts when the page next reports that it is not busy. A failed
  install is refused as `transport_failed`, and the wait ends.
- **Restart** goes through the app's exit path, so a child Node and the
  remote tunnels shut down as on a quit.
- **The card** (`apps/web/src/shell-data/update-card`) shows the version,
  Restart to update (then Updating…) and Later. On a busy page it says a
  Session is working and offers Update when idle instead. Later hides that
  version until a newer one is ready; a shell waiting for idle keeps
  waiting.

Planned with the transport, not built: the source keeps the previous app
beside the new one and restores it when the new one writes no ready record
after a restart; and the app installs its bundled Node when the Node is
idle, through the Node's own `release` commands, never downgrading.

## Node lifecycle

The web renderer's boot screen (`apps/web/src/host/boot`) mounts its pages
only after `node_lifecycle_status` reports a ready Node. While it waits it
shows the app's shape; when the Node cannot start it shows one plain
sentence, a **Try again** button (`node_lifecycle_start`) and **Copy
details**. The details (Node state, reason, profile, service state and the
terminal commands to check or start the Node) stay folded below; the screen
never asks you to run a command.

At launch, and on `node_lifecycle_start`, Desktop uses the profile's ready
Node if its descriptor and an authenticated `node.status` agree (`owner:
"external"`; Desktop never stops it). Otherwise a release build sets up and
starts its [bundled Node](#the-bundled-node-macos). In a development build only
(`pnpm dev:desktop`), if `MAIA_DESKTOP_NODE_EXECUTABLE` names an absolute
executable owned by you (or root) and writable by nobody else, Desktop runs it
as
`<executable> --desktop --profile <profile>`, waits up to 60 seconds for its
readiness record, checks that the descriptor and `node.status` report the same
process and instance, and supervises it (`owner: "desktop"`). On quit it sends
SIGTERM, then SIGKILL after 10 seconds. A failed start is reported as
`failed` with a reason (`spawn_failed`, `exited_before_ready`,
`readiness_invalid`, `readiness_timeout`, `identity_mismatch`,
`exited_after_ready`, `install_failed`) and is not retried within 5 seconds.
Without a Node, an executable or a bundled Node, the state is `unavailable`
(`node_not_running`). Both `failed` and `unavailable` also name
the shell's `profile` whenever it holds a valid one, which is every reason
except `profile_invalid`; otherwise the key is absent.

### The bundled Node (macOS)

A release build carries a Node in `Maia.app/Contents/Resources/node-bundle`:
`manifest.json`, the installed `@maiaos/node` release tree as
`release.tar.gz` (with the Node.js that runs it at `runtime/bin/node` inside
the tree), a Node.js `runtime/node` and the `maia-node` program that installs
it. When no ready Node answers, the shell sets the Node up itself, per user,
with no prompt and no administrator rights (owner, 3 Dec; amends D-450). Each
step is a run of the Node's own commands, in a process group the shell kills
when it quits, with at most 5 minutes and 1 MiB of answer per step:

1. `maia-node release status --json` with the bundled program. A Maia home
   that serves another profile stops here (`install_failed`); one whose
   selected Node is the same version or newer in the same channel is kept,
   never downgraded.
2. `maia-node release install <version> --from <archive> --json`: the same
   install lock, staging, record and digest checks, durability flush and
   layout as `release install`, without a download or `pnpm`.
3. `maia-node release use <version> --profile <profile> --yes --json`, run
   by the installed tree's own Node.js, so the selection never points into
   the app. A version that migrates the profile's data is selected: the
   switch records a restore point, and the Node migrates the data at its
   first start, after a backup, which `release use previous` restores.
4. `maia-node service install --profile <profile> --yes --json`: the
   per-user LaunchAgent that starts the Node now and at each login
   (`maia-node service remove` undoes it). The shell waits up to 30 seconds
   for that Node. If the service fails to install, or its Node is not ready
   in time (the shell then removes the service again), the shell starts the
   installed `maia-node` as its supervised child instead, so one Node serves
   the profile either way.

The service is installed before the first start, not after it: a child Node
started first would hold the profile's lock against the service's Node. A
failed step reports `install_failed`; the Node's own answer (it writes a
failed `--json` answer to stderr, which the shell reads) goes to the setup
log, `~/Library/Logs/Maia/desktop-<profile>.log`, one line per step with its
time.

`shell_capabilities` tells the page which of those steps the installed Node
supports, so the page offers only those (D-395). It returns
`{ schemaVersion: "maia.shell/capabilities/v1", channel, folderPicker, nodeService, nodeServiceInstalled, secretEntry, version, buildCommit }`;
`folderPicker` is true on macOS, where the [folder chooser](#folder-chooser)
exists, `secretEntry` is true (the page may take a secret's value for the
local Node, which the bridge and the sheet above guard), and an older shell
that sends neither field reads false. `version` is the app's version and
`buildCommit` the commit `MAIA_DESKTOP_BUILD_COMMIT` gave the build; a
development build sends no `buildCommit`, and an older shell neither.
On macOS it runs the Maia home's installed launcher (`$MAIA_HOME/bin/maia-node`,
else `~/.maia/bin/maia-node`, held to the same ownership rule as
`MAIA_DESKTOP_NODE_EXECUTABLE`) as
`maia-node service show --profile <profile> --json`. It passes no token in its
arguments or on stdin; the child inherits the shell's environment and working
folder, like the Node the shell starts (D-397). `nodeService` is true only
when that run exits 0 within 5 seconds with an `ok` answer of at most 64 KiB
whose `result.installed` is a boolean; `nodeServiceInstalled` is that
`installed`, and false whenever `nodeService` is false. A missing launcher, a
failed, slow or malformed answer, another platform, a second call while one
runs, or a closing shell all read as `nodeService: false`.

`nodeService: false` means the shell could not confirm the service now; it is
not proof the service is absent. A page that needs to know asks again (at boot
and after a service step, never in a loop). Each call asks again: no answer is
kept. The check runs in a process group of its own, killed as a whole at its
time limit or when the shell shuts down, and its first process is killed in
both cases even if it left that group. A process that the launcher started
and that itself left the group is not killed, and a check started in the last
instant before the shell exits can outlive it. It starts, installs and writes nothing.

The ownership rule follows symbolic links, checks no parent folder, and the
path is resolved again when the check starts. On a real install the Maia home
is `0700`, so only you can replace the launcher.

Desktop holds a private stdin pipe for each Node it starts and sets
`MAIA_DESKTOP_PARENT_PIPE=1` on that child only. Closing Desktop, SIGTERM,
SIGINT or a native host crash closes the pipe, including during startup.
The Node interrupts its existing Effect scope to drain workers, the journal
and runtime files. After 10 seconds it kills itself if draining has not
finished. Rust also owns the child from spawn through readiness, stops it
on drop, and fences new starts once shutdown begins. No PID discovered from
a descriptor is ever used to stop an attached Node.

Use a Node build that implements this pipe contract and an `exec` wrapper
that preserves stdin. Standalone `maia-node --desktop` does not watch stdin
unless the parent explicitly sets the flag. A renderer-only crash does not
close the native host's pipe. The crash deadline requires a responsive Node
event loop; it is not a guarantee against a frozen Node or operating system.

- `MAIA_PROFILE` selects a named profile (default `default`), the one profile
  setting the CLI reads, with the same names and an empty value meaning the
  default. A descriptor is accepted only from its own profile's runtime
  directory. Desktop no longer reads `MAIA_DESKTOP_PROFILE`: while it is set,
  Desktop warns once at launch and uses `MAIA_PROFILE`.
- `MAIA_DESKTOP_NODE_EXECUTABLE` is a development setting. `pnpm dev:desktop`
  enables the `dev-node-executable` Cargo feature that makes Desktop read it,
  and release builds read nothing. It is trusted: Desktop runs it as you, with
  your environment, so point it only at a Node you built or installed. It must
  work without your shell's `PATH`. For a
  repository build, point it at a private wrapper such as
  `exec /absolute/path/to/node /absolute/path/to/services/node/dist/bin/maia-node.mjs "$@"`.
- `MAIA_DESKTOP_SYNC_PROBE` and `MAIA_DESKTOP_SYNC_LAUNCH` are read only by a
  build with the `dev-sync-probe` Cargo feature. Only the SYNC-HIDDEN timing
  harness (`apps/web/e2e/sync`) enables it; no release or `pnpm dev:desktop`
  build does. Such a build launches on macOS without taking focus. It then
  hides its window, or shows and at once minimizes it, and answers the harness on the Unix socket
  that `MAIA_DESKTOP_SYNC_PROBE` names (`src-tauri/src/sync_probe.rs`).
  Such a build also reads `MAIA_DESKTOP_SYNC_SSH`, an absolute path that
  replaces `/usr/bin/ssh` for remote Nodes: the harness's `--remote` case
  points it at a stand-in that runs a second test Node's bridge on this Mac.
  Every other build runs `/usr/bin/ssh` alone.

## Release channels

One Mac can run Maia Stable and Maia Nightly side by side: each channel is a
separate app with its own Node and data. One file,
[`src-tauri/channels.json`](./src-tauri/channels.json), names each channel;
the channel build writes the name, identifier and icons into the bundle, and
the shell reads the profile and Maia home from the same file by the
identifier it was built with.

| Channel | App            | Bundle identifier          | Profile   | Maia home         | Node service            |
| ------- | -------------- | -------------------------- | --------- | ----------------- | ----------------------- |
| Stable  | `Maia`         | `dev.maia.desktop`         | `default` | `~/.maia`         | `dev.maia.node.default` |
| Nightly | `Maia Nightly` | `dev.maia.desktop.nightly` | `nightly` | `~/.maia-nightly` | `dev.maia.node.nightly` |
| Dev     | `Maia Dev`     | `dev.maia.desktop.dev`     | `dev`     | `~/.maia-dev`     | `dev.maia.node.dev`     |

- Stable keeps the identity the app had before channels, so an existing
  `Maia.app` and its data stay where they are.
- The profile names the Node's state folder, runtime folder, port record and
  service, so two channels' Nodes never share them. The Maia home holds the
  installed releases, settings and sign-ins; the shell sets `MAIA_HOME` to the
  channel's home for itself and every Node command it runs, and the service
  pins it.
- `MAIA_PROFILE` and `MAIA_HOME` still win over the channel's defaults, as
  before.
- An identifier the file does not list has no defaults and never falls back
  to Stable's: it starts only when `MAIA_PROFILE` and `MAIA_HOME` name a
  profile and an absolute Maia home that are no listed channel's, and
  otherwise refuses at start (exit 78) with a message that names
  `channels.json` and the identifier. It shows the Dev badge.
- Each channel has its own data folder (`~/Library/Application Support/<identifier>`)
  and icon, in black and white alone: Stable a white mark on a black
  tile; Nightly a black mark on a white tile over a black NIGHTLY band;
  Dev a white mark inside a dashed edge over a white DEV band. No channel
  registers a URL scheme.
- One running app per channel and profile: a second launch brings the first
  window forward and exits. The first process holds a lock in the channel's
  data folder for its life; a later launch wakes it over a socket in the
  temporary folder (`$TMPDIR/maia-desktop-<digest>.sock`). Another
  channel, or another profile in the same channel, runs beside it.
- The page shows the channel: a `Nightly` or `Dev` badge beside `Maia` in the
  top bar, and the name in About. Stable shows none. The shell reports its
  channel in its capability record (`channel`); a browser tab follows the
  profile of the Node that served it (`nightly` shows Nightly, `dev` Dev).
- About (from the launcher) and Settings > Node > Versions list the channel,
  the app's version and build commit, and the Node's, from the capability
  record and `node.status`. The channel build gives the app the version of
  the Node release it bundles, and records `MAIA_DESKTOP_BUILD_COMMIT`, else
  the release's `MAIA_SOURCE_REVISION`; a build without either records none.
- Nightly is the Desktop app of the canary line (D-288 keeps canary the
  only release channel); Stable has no release yet.
- Nightly .dmg on each canary release (Source candidate).
- `pnpm dev:desktop` runs with the worktree's own identity, profile and Maia
  home, so it never shares a lock, data folder, profile or Node with an
  installed app ([worktree dev identities](../../docs/contributing/development.mdx#worktree-dev-identities)).
- Services installed before the service pinned `MAIA_HOME` restart once on
  the next `maia-node service install`, which writes the new definition.

`build:nightly` and `build:stable` run `scripts/channel-build.mjs`: the
[bundled Node](#the-bundled-node-macos), `tauri build` with the channel's
overlay (written to `src-tauri/target/channel/<channel>.conf.json`), an
ad-hoc signature, a `codesign --verify --deep --strict` check, and a disk
image made with `hdiutil` that holds the app and a link to `/Applications`.
They need an Apple silicon Mac and print the two paths:

```text
apps/desktop/src-tauri/target/release/bundle/macos/Maia Nightly.app
apps/desktop/src-tauri/target/release/bundle/dmg/maia-nightly-macos-arm64.dmg
```

`scripts/release/desktop-smoke.mjs --dmg <path>` checks a disk image the way
a visitor's Mac opens it: a quarantined copy, mounted, the app copied into a
scratch Applications folder, its signature verified, the quarantine mark
cleared as the first-open step does, the app opened with a scratch `HOME`,
then the bundled Node's `maia node status` through the CLI the app installed
and the page's ready record, and that a second launch wakes the first app
and exits. It quits the app, removes the service it installed, deletes what
it created and fails if anything stays. It refuses to start when the
profile's service runs or its Node or web-storage folders exist, so it never
shares a Node or data with an app of this Mac; pass
`--profile <scratch name>` there.

## Dogfooding build (unsigned, macOS)

```sh
pnpm turbo run build --filter @maiaos/node
pnpm --filter @maiaos/desktop build:app
```

The first command also builds the packages the Node depends on, so it works
on a fresh clone.

`build:app` first writes the [bundled Node](#the-bundled-node-macos): it
installs the release `MAIA_DESKTOP_NODE_RELEASE` names (default `canary`)
into `src-tauri/target/node-bundle-work` with this checkout's `maia-node`,
so a rebuild of the same release downloads nothing, and packs it with the
Node.js that runs the build (it must be the `.node-version` one) into
`src-tauri/target/node-bundle`. Run it through `pnpm`, which it uses for the
install.

The app is written to
`apps/desktop/src-tauri/target/release/bundle/macos/Maia.app`. It is unsigned
(ad hoc), has no updater and is for your own Mac only; Gatekeeper may ask you
to open it from Finder's context menu the first time. Open it; it installs and
starts its Node when the profile has none:

```sh
open apps/desktop/src-tauri/target/release/bundle/macos/Maia.app
```

Keychain access rebuilt across builds needs a stable signing identity, which
this build does not have (planned with RL5).

## Self-update while dogfooding

**Source candidate.** An agent edits the app's own code and commits it to a
branch; a follower rebuilds Desktop from that branch in the background, swaps
the new build in, and rolls back if the new build does not come up. It is not
an updater: it downloads nothing and Desktop still has no updater plugin
(signed updates are RL5).

```sh
pnpm dev:desktop:follow                                  # follow main every 60 s
pnpm dev:desktop:follow --ref feat/x --restart now --once  # one pass, swap at once
```

Options: `--checkout` (this checkout), `--ref` (`main`), `--state`
(`<checkout>/.cache/dev/desktop-follow`), `--interval` (60 s), `--once`,
`--stop-after` (seconds), `--restart now|on-exit` (`on-exit` swaps when you
quit the app), `--ready-timeout` (90 s), `--build-timeout` (2700 s),
`--build-command`, `--app` (relative to the build worktree, or absolute) and
`--retry-bad` (forget the trees marked bad). Defaults build `build:native` on
Linux and `build:app` on macOS, and look for the app under
`apps/desktop/src-tauri/target`, or under an absolute `CARGO_TARGET_DIR` when
that is set: the build inherits it, so one shared cargo target serves the build
worktree. The follower deletes the built app before each build, so with a shared
target another worktree's `release/maia-desktop` (`Maia.app` on macOS)
disappears while a follower build runs.

Each pass:

1. Reads `--ref` and hashes the source tree Desktop builds from: `apps/web`,
   `apps/desktop`, the workspace packages they depend on, the root manifests
   and the lockfile. The same tree builds nothing, so docs, `scripts/` and
   unrelated packages never trigger a rebuild.
2. Builds in a detached worktree at `<state>/build`, copies the app to
   `<state>/releases/<12-character commit>/` and keeps the current and previous
   release plus three more. A build that runs past `--build-timeout` (time the
   machine slept does not count) or dies to a signal is stopped with its whole
   process group, tried once more and never marked bad; if it is interrupted
   again the follower leaves that tree alone until it restarts. The same holds
   for an app that does not contain the build's full commit (another worktree's
   build replaced it in a shared target): the follower logs it and publishes
   nothing. Only a build that exits with an error inside its deadline marks the
   tree bad.
3. Starts the release directly with `MAIA_DESKTOP_READY_FILE=<state>/ready.json`.
   The renderer calls `shell_ready` once the boot gate has rendered, and
   Rust writes `{commit, tree, pid, readyAt}`. Only a record that matches the
   release's commit, tree and process counts.
4. Rolls back when no record arrives within `--ready-timeout`, or the same
   tree exits 3 times in 10 minutes: it marks the tree bad in `state.json`,
   stops it, starts the previous good release and prints
   `rolled back <new> -> <previous>: <reason>`. A release that never reported
   ready is never the previous one. A bad tree is not rebuilt; the
   next edit has a new tree and builds, and `--retry-bad` builds the marked
   trees again. With `--restart on-exit`, a built release that is waiting for
   the app to quit is dropped when the ref returns to the running tree.

`<state>` also holds `build.log`, `app.log` and a `lock`. Stopping the follower
leaves the app running and the next start adopts it. An app that quits with
code 0 after it was ready stays closed; a crash starts the same build again.
Exit codes: 0 ok, 1 failed, 2 usage, 3 `--once` ended after a failed build or
a rollback, 4 another follower holds the state directory.

Limits: a lock left by a live process needs removing by hand; stopping a macOS
app with SIGTERM may not be a clean quit.

`pnpm dev:desktop:acceptance --root <new directory>` proves the loop on a
scratch clone of this checkout's committed HEAD: first build, a visible edit
(the window title), a deliberately broken edit that must roll back, and a stop
that must leave the app running. It prints `PASS` or `FAIL` per step with
timings and writes `desktop-follow-acceptance.json` under the root. The real
run builds Tauri, so the first one is slow. `--fake` swaps the build for a
small stand-in and finishes in seconds on any machine; `pnpm test:tooling`
runs it.

Observed: the real run passed twice on Linux on 9 Nov 2026, in a build
container under Xvfb with WebKitGTK and no Node attached (the first screen
reads "Maia isn't running"). Each run built the first commit, swapped in a
visible edit (the window title became "Maia acceptance"), failed readiness on a
deliberately broken edit (the ready timeout, 120 s), marked it bad and started
the previous build again, and left the app running when the follower stopped.
The real runs did not exercise a build timeout, a cancel, a retry, a sleep or
`--retry-bad`; only the unit and state-machine tests cover those. A real run on
macOS is still pending.

## Status and direction

The bundled Node, measured on one Apple silicon Mac with an unsigned
build of `0.1.0-canary.90` (3 Dec 2026): the app is 321 MB (release
archive 194 MB, Node.js 117 MB) and an installed home 653 MB. A first open
with no Node reached a ready Node in 27.6 to 35.6 s over four runs, with no
click; installing from the archive took 26 to 33 s of it, about half
unpacking some 25,000 files and half the install's per-file durability
flush. A later open with the service running mounted the page in 1.3 s.

Implemented as source candidates: the descriptor-derived `node_request`
bridge, native confirmation, Node detection and supervision, the unsigned local
bundle, the Node status view, the live Session list,
Workspace scope and portfolio reads, managed text requests with explicit
confirmation, question answers, voice through Vercel AI Gateway, and a retained
live-terminal bridge that the current route does not mount, and the Work
cockpit over this computer's Node and every registered remote Node. Planned: signing,
notarization and a signed updater (RL5); a reviewed Linux confirmation dialog; the full-screen cockpit in
the [UI specification](https://maia-os.vllnt.com/en/docs/clients/ui); live observation of remote
Nodes over the bridge; and a "Create or Pair Node" journey (device pairing
over the tailnet, for mobile first), which is designed in the
[client architecture](https://maia-os.vllnt.com/en/docs/clients/architecture) but not
implemented.

## Development

```sh
pnpm --filter @maiaos/desktop lint
pnpm --filter @maiaos/desktop typecheck
pnpm --filter @maiaos/desktop test
pnpm check:desktop
```

`cargo` must be on `PATH`. A Rust toolchain installed without its shell
setup keeps `cargo` in its own `bin` folder: add that folder to `PATH` first,
or the native checks stop at the first `cargo` call. `pnpm build:renderer`
builds the web export and the workspace packages it reads, through turbo.

Linux builds need the `webkit2gtk-4.1` and `openssl` development packages.
Delete `apps/desktop/src-tauri/target` or `apps/web/out` to recover from a
corrupted local build; both are rebuilt per worktree.

## Documentation

- [Desktop and mobile client architecture](https://maia-os.vllnt.com/en/docs/clients/architecture)
- [UI specification](https://maia-os.vllnt.com/en/docs/clients/ui)
- [Web app](../web/README.md), whose `src/host` seam is the one place the page
  touches the shell
- [Development guide](../../docs/contributing/development.mdx)

## License

Maia is licensed under the [MIT License](../../LICENSE).
