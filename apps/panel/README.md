# @maiaos/panel

The local web panel of Maia OS: a static single-page build of
[`@maiaos/web-ui`](../../packages/web-ui/README.md) that a Node serves to a
browser on the same origin (D-278, local web panel first). It lists the Node's
Agents, Routines and Interactions.

**Status: Source candidate.** The app is private and unpublished. The Node
does not serve it yet: issue #389 tracks the `/panel/` route, the content
policy and the session.

## Build

```sh
pnpm --filter @maiaos/panel build   # apps/panel/dist
```

The build is `index.html` and content-hashed assets, with no inline script, so
the content policy `default-src 'self'` holds. Every path is relative, so the
Node can serve the folder under any prefix.

## Entry points

| Path                   | Responsibility                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `src/bin/main.tsx`     | Mounts `MaiaHost` and `AppShell` with the browser transport and the Node identity of the page's origin                            |
| `src/platform/browser` | `createBrowserTransport`: a `MaiaTransport` that posts operation envelopes to `/panel/api/operations` in the Node API's HTTP form |
| `e2e/records.spec.ts`  | The browser proof on a test Node, at 1440x960 and 390x844                                                                         |
| `e2e/test-node/`       | Test infrastructure: the test Node, the served build, the relay and the seed                                                      |

## Browser transport

The transport posts each envelope to `POST /panel/api/operations` on the
page's origin with `credentials: "same-origin"`. The body and the response have
the Node API's operation format; the path is the panel's own because the
session cookie is scoped `Path=/panel/`, and a browser sends it to no other
path. The transport holds no credential and sends no `Authorization` value. It
wraps `fetch` at one boundary and lifts it into Effect. A unit test compares
the method and body it builds with the SDK's Node API request for the same
envelope, so the two cannot drift.

`PENDING(#389)`: the path and the session header are two named constants,
`PANEL_OPERATION_PATH` and `PANEL_SESSION_HEADER` in
`src/platform/browser/browser.ts`, until the Node serves the path and defines
the header. The `#code=` redemption, the `POST /panel/session` call and the
observation WebSocket ticket wait on the same issue, and the lists read again
on a timer until the ticket exists.

## Test

```sh
pnpm --filter @maiaos/panel typecheck
pnpm --filter @maiaos/panel lint
pnpm --filter @maiaos/panel test                     # the transport unit tests
pnpm --filter @maiaos/panel build
pnpm --filter @maiaos/panel exec playwright test --workers=1
```

The Playwright suite needs the built Node and the Playwright browser:

```sh
pnpm --filter "@maiaos/node..." build
pnpm --filter @maiaos/panel exec playwright install chromium-headless-shell
```

It starts `services/node/dist/bin/maia-node.mjs` in test mode in a fresh
temporary root, serves `dist` with the #389 content policy, and seeds a
Project, an Agent and a Routine through the SDK. Playwright's `page.route`
relays each operation envelope the page posts to `/panel/api/operations` to
the test Node with the test Node's own credential. **The relay is test infrastructure. It is not shipped
and it is not the proof of the Node's own `/panel/` route (APP-2.3).** The
specs check each screen's record or truthful state, keyboard and history
navigation, a forced `unsupported_method` and `protocol_incompatible`, zero
console errors and zero axe violations. Screenshots land in
`apps/panel/.artifacts/app-2-2a/`, which git ignores.

The seed starts no Session, which would start a process, so the Interactions
screen shows `No Sessions in this Project yet.`
