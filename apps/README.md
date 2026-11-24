# Applications

Applications are replaceable clients of Maia's protocol. They do not own
durable control-plane truth.

- [`cli`](./cli/README.md) — reference client and first complete product surface.
- [`client`](./client/README.md) — one shared Expo product application for the
  Tauri-hosted Desktop renderer and native iOS/Android builds.
- [`desktop`](./desktop/README.md) — macOS-first Tauri packaging and narrow
  native boundary.
- [`panel`](./panel/README.md) — the local web panel: a static build of
  `@maiaos/web-ui` that a Node serves to a browser on its own origin.
- [`web`](./web/README.md) — the Maia web app: a Next.js application on
  `@vllnt/ui` that a person opens in a browser, signed in with the panel's
  pairing code, reading the Node only through `@maiaos/sdk`.

Desktop is the first graphical product. Mobile follows from the same
`apps/client` application. The Expo web export is not a control application: it
is local Tauri content and a headless test artifact. The web surface is the
local panel above, which a Node serves to a browser (D-278). Expo Go is not a
product or qualification target.

Business mutations must use the protocol registry rather than direct UI,
Tauri, Expo, voice, or agent-extension handlers. The complete voice-first,
single-cockpit, infinite Swarm Canvas, streaming, mobile, and qualification
contract is in
[`docs/clients/architecture.md`](https://maia-os.vllnt.com/en/docs/clients/architecture). See also
[architecture](https://maia-os.vllnt.com/en/docs/architecture) and [roadmap](../ROADMAP.md).
