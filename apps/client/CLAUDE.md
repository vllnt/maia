# `@maiaos/client` rules

Follow the root [AGENTS.md](../../AGENTS.md). This package is the iOS shell:
a native host for apps/web's static export, never a second UI and never a
second authority (D-381). Read the [client README](./README.md) and
[apps/web's rules](../web/AGENTS.md) ("One UI for every client") before
changing its scope.

## A shell, no UI files

- No screen, component, route or style lives here. The JavaScript is
  `index.ts`, which mounts the one native view, and `app.config.ts`; there
  is no `src/` tree and no `.tsx` or `.jsx` file. `apps/web`'s
  `scripts/front/one-ui.test.ts` fails a change that adds one.
- A state only the shell has (not paired, a refused permission) is drawn by
  apps/web when the shell reports it through the boot lifecycle, never here.
- Generated native projects (`ios/`, `android/`) stay out of git; the Swift
  module in `modules/maia-shell` and the config are the source.

## The bridge

- The shell answers the commands `@maiaos/sdk/shell` names and nothing
  else: the lifecycle reads, `shell_capabilities`, `shell_ready`,
  `shell_pair`, `shell_unpair`, `shell_nodes_list`, `shell_node_select`,
  `node_request`, `node_cancel`,
  `observation_subscribe`, `observation_cancel`, `session_attach`,
  `session_detach` and `shell_badge_set`.
  `scripts/bridge.test.mjs`
  checks the Swift bridge against the SDK's names.
- It sends each envelope the SDK built to the paired Node the request
  targets (`paired:<id>`, or the active one) and returns the answer. It never
  builds, inspects or rewrites an operation, with four exceptions:
  - it removes the credential from a redemption's answer before the page
    sees it;
  - on an HTTP 401 it reads only the error's code and message, to forget a
    pairing the Node refused (`pairingRefusals` in `ShellBridge.swift`). That
    changes nothing the page receives and logs nothing;
  - for `observation_subscribe` and `session_attach`, `StreamRelay.swift`
    checks the unauthenticated subscribe message's shape, adds the paired
    credential on `/api/v1/observations` and delivers bounded frames to
    `window.__MAIA_SHELL__._deliver`;
  - a test hook for seeded Maestro runs: it sends `x-maia-relay-ack` only to
    an `http://127.0.0.1` origin that answered `x-maia-relay-tap: 1` in the
    same document generation, never to any other Node.
- Each paired Node's credential lives in its own iOS Keychain item (this
  device, after first unlock); the Node list reads the items' labels, never
  a credential. Never log it, the pairing code, the Node's address or a
  payload.
- The only App Transport Security exception is `NSAllowsLocalNetworking`.
  Never add arbitrary loads, a per-domain exception or a transport that
  sidesteps ATS.
- Admit only an HTTP origin on loopback or a private IPv4 address with an
  explicit port, or a canonical HTTPS origin on a DNS name, as the Node API
  does; refuse anything else before I/O. TLS uses the system's validation
  alone, and a refused handshake is `node_unreachable`.

## Proof floor

- Run `lint`, `typecheck` and `test` here, and apps/web's tests, after a
  change.
- A change to the Swift module needs a simulator build and a run of the
  boot → pair → list → read journey, with screenshots of the simulator only
  (`xcrun simctl io <device> screenshot`). Never script the Mac's GUI.
