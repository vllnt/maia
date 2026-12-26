# @maiaos/panel

The local web panel of Maia OS: a static single-page build of
[`@maiaos/web-ui`](../../packages/web-ui/README.md) that a Node serves to a
browser on the same origin (D-278, local web panel first). It lists the Node's
Agents, Sessions, Routines and Interactions, the Inbox of requests that wait
on a person, each approved, denied or answered there, and of texts Sessions
posted for them to read, each marked read there, and the skills a
Workspace pins. A Session shows its branch, its
live transcript and its goal, and takes a message or a steer of its running
turn; an Agent's persona is edited through a preview, and Chat opens a Session
of that Agent.

**Status: Source candidate.** The app is private and unpublished. A Node
serves it at `/panel/` on its loopback listener (#389): an installed Node from
the copy its build places in `dist/bin/panel/`, a workspace Node from the
`@maiaos/panel` package build. A Node that `maia-node remote install` installs
serves the same files from `panel/` in its release folder
(`versions/<release>/panel/`, beside the bundle): the Node's release manifest
lists each file with its SHA-256 (role `panel`), and the install checks and
copies them. A release whose manifest lists none ships no panel and answers 404.
`e2e/served.spec.ts` proves the sign-in and the screens against that route.

## Build

```sh
pnpm --filter @maiaos/panel build   # apps/panel/dist
```

The build is `index.html` and content-hashed assets, with no inline script, so
the content policy `default-src 'self'` holds. Every path is relative, so the
Node can serve the folder under any prefix.

The build also writes `module-inputs.json`, the source files it bundled. The
Node's build (`services/node/scripts/bundle/bundle-panel.mjs`) copies `index.html` and
`assets/` beside its bundle and reads that list, so the packages the panel
bundles appear in `maia-node.NOTICES.txt` and `maia-node.cdx.json`; a bundled
package without a license or notice fails the Node's build. A release build
also fails when `apps/panel/dist` is missing.

## Entry points

| Path                    | Responsibility                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/bin/main.tsx`      | Starts the session, then mounts `MaiaHost` and `AppShell` with the browser transport behind the sign-in gate                                      |
| `src/sign-in`           | The "Sign in again" notice with its field for the printed link or code; the sign-in state and the sign-out come from `@maiaos/sdk/browser/effect` |
| `e2e/served.spec.ts`    | The proof against the Node's own `/panel/` route, signed in with `maia panel open --json`, at 1440x960 and 390x844                                |
| `e2e/records.spec.ts`   | The screens on a test Node through the relay, at 1440x960 and 390x844                                                                             |
| `e2e/skills.spec.ts`    | The Skills screen on a test Node: the pinned set and its drift, a rollback after its preview, and the two steps it names as unavailable           |
| `e2e/node-name.spec.ts` | The Node's own name in the header, and a routine file's `host` checked against it, or refused while it is unnamed                                 |
| `e2e/test-node/`        | Test infrastructure: the test Node, the served Node, the static site, the relay, the seed and the per-area seeds                                  |

## Browser transport

The transport (`createBrowserTransport` in `@maiaos/sdk/browser`, shared with
`@maiaos/web`) posts each envelope to `POST /panel/api/operations` on the
page's origin with `credentials: "same-origin"`. The body and the response have
the Node API's operation format; the path is the panel's own because the
session cookie is scoped `Path=/panel/`, and a browser sends it to no other
path. The transport holds no credential and sends no `Authorization` value. It
wraps `fetch` at one boundary and lifts it into Effect. It checks each request
and each response against the generic protocol envelope, not the operation
registry, so a screen can send an operation the registry lacks yet through
`host.request`, whose caller passes the result's Effect `Schema`; the Node
checks every request against its registry. A unit test compares the method and
body it builds with the SDK's Node API request for the same envelope, so the
two cannot drift, and others cover an unknown method, a refusal with a code of
its own and a body that is no envelope.

## Sign-in

`maia panel open` mints a one-time operator pairing code and opens
`/panel/#code=<code>`. Before its first request the panel removes the fragment
from the address (`history.replaceState`), then posts the code to
`POST /panel/session`. The Node sets the HttpOnly, `SameSite=Strict` cookie on
`/panel/` and returns the session value, which the panel keeps in the origin's
session storage and sends in the `NODE_API_PANEL_SESSION_HEADER` header beside
the cookie; neither works alone. The paths and the header name come from
`@maiaos/protocol`. A reload keeps the session. A refused code, a page with no
session, or a 401 on any operation (an expired session, or a sign-out with
`DELETE /panel/session`) shows "Sign in again" with the command to run, never
a blank page.

A page opened without a code shows that notice with one field, `Sign-in link
or code`. A person pastes the link `maia panel open` printed, or its bare code,
and the panel redeems it at `POST /panel/session` like a `#code=` fragment: the
code goes in the request body, never the address or the history, and the field
clears. A refused code shows an inline error and keeps the form.

The header's `Sign out` control (passed to `AppShell` as `signOut`) sends
`DELETE /panel/session` with the cookie and the session header, with the same
30 second deadline as an operation. The panel then forgets its session value
and shows "Sign in again", even when the request fails (offline, a 5xx, no
answer): the Node's cookie lasts until it expires, but the Node needs the
cookie and the session value together, and the page holds none.

## Live changes

The panel passes `MaiaHost` the SDK's `createBrowserNodeChangeSource` over the
same origin and session as its transport. Each subscription takes a one-use
ticket from `POST /panel/api/observation-ticket` and opens the socket at
`/panel/api/observations`; the operator's bearer never reaches the page. The
Sessions list reads `session.list` and `board.task.list` again about half a
second after the Node commits a change of a Session or a board task, and every
10 seconds as a net. On a test Node, a `session.rename` shows on the list
within about a second of its receipt (`e2e/served.spec.ts` writes each
measured latency to `.artifacts/app-2-3x/live-rename-<project>.json`).

`PENDING(#389)`: the other lists, the transcript and the Inbox still read
again on a timer.

## Test

```sh
pnpm --filter @maiaos/panel typecheck
pnpm --filter @maiaos/panel lint
pnpm --filter @maiaos/panel test                     # the transport, sign-in and gate unit tests
pnpm --filter @maiaos/panel build
pnpm --filter @maiaos/panel exec playwright test --workers=1
```

The Playwright suite needs the built Node and the Playwright browser:

```sh
pnpm --filter "@maiaos/node..." build
pnpm --filter @maiaos/panel exec playwright install chromium-headless-shell
```

It starts `services/node/dist/bin/maia-node.mjs` in test mode in a fresh
temporary root, with `XDG_STATE_HOME` and `XDG_RUNTIME_DIR` inside it, and
seeds a Project, an Agent and a Routine through the SDK.

`e2e/served.spec.ts` points the Node at `dist` (`MAIA_NODE_TEST_PANEL_DIRECTORY`,
read in test mode alone), runs the built `maia panel open --json` for each
sign-in and opens the printed page: no relay. It checks the fragment leaves the
address, each screen through the real Node, a reload, a second use of the same
code, a sign-out from the header (the Node refuses the ended session from
outside the page) and a held sign-out request (the one `page.route`, which
continues the request to the Node unchanged), a page without a code that takes
the pasted link or code, and a refused paste. It checks that every request
stays on the Node's `/panel/` path, zero console errors besides the Node's
expected 401 refusals, and zero axe violations. Screenshots land in
`apps/panel/.artifacts/app-2-3x/`.

The other specs serve `dist` from a static site with the #389 content policy,
and Playwright's `page.route` relays each operation envelope the page posts to
`/panel/api/operations` to the test Node with the test Node's own credential.
The relay carries no change feed: it answers the ticket request with a
placeholder and holds the observation socket open without a frame, so those
screens read on their timers;
the page starts with a placeholder session value, so it skips the sign-in.
**The relay is test infrastructure. It is not shipped.** The relay specs
check each screen's record or truthful state, keyboard and history
navigation, a forced `unsupported_method` and `protocol_incompatible`, zero
console errors and zero axe violations. Screenshots land in
`apps/panel/.artifacts/app-2-2a/`, which git ignores.

The seed starts no Session, which would start a process, so the Interactions
screen shows `No Sessions in this Project yet.`

### Specs for a feature area

A screen's spec builds on two conventions, so a new area edits no shared file:

- `e2e/test-node/seed/seed-<area>.ts` exports `seed: AreaSeed`
  (`(context) => Promise<void>`, in `areas.ts`). The harness runs each such file
  after the base seed, in name order, with the SDK `client`, the seeded
  `projectId` and the test Node's temporary `root`, and lists the areas that
  seeded in `Harness.seeded`. `seed-routines.ts` and `seed-sessions.ts` are
  empty stubs for the two areas, and `seed-inbox.ts` is one too: the test Node
  starts no worker, so it holds no approval or must-read text, and
  `inbox.spec.ts` answers the approval and inbox methods at the relay with the
  faked Node of `seed-inbox.ts`.
  `notifications.spec.ts` reuses that faked Node and replaces the page's
  `Notification` before the panel loads with one that records what the panel
  asks it to show, so the spec asserts the notification's title, tag and data
  and that none of the request's text is in them.
- `overrideMethod(page, method, handler)` (in `relay.ts`) answers one method in
  place of the Node and leaves every other method to the relay. `handler`
  receives the request's parameters and the call's number, counted from 0, and
  returns `{ result }`, `{ refusal, message?, retryable? }`, `{ silence: true }`
  (the browser's request fails) or `undefined` (that call goes to the Node).
  Register it after `watchPage`. A `result` must match the SDK's schema for the
  method. The test Node starts no Session, so a Session spec answers its
  methods this way.

`e2e/core.spec.ts` proves both. It also proves the whole path of an operation
the registry lacks: `e2e/probe/` is a test-only page, which the harness builds
into a temporary folder and serves under `/probe/` when a spec starts it with
`startHarness({ probe: true })`. Its screen sends `goal.show` through
`host.request` over the real browser transport, and the spec answers it with
`overrideMethod`. Name a new area's specs `e2e/<area>*.spec.ts`, or put them in an `e2e/<area>/`
folder, and do not edit the harness files: ask the app lead.
