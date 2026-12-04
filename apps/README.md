# Applications

Applications are replaceable clients of Maia's protocol. They do not own
durable control-plane truth.

- [`cli`](./cli/README.md) — reference client and first complete product surface.
- [`client`](./client/README.md) — the iOS shell: a native host for `web`'s
  static export that reaches a paired Node over the shell bridge.
- [`desktop`](./desktop/README.md) — macOS-first Tauri packaging and narrow
  native boundary.
- [`panel`](./panel/README.md) — the local web panel: a static build of
  `@maiaos/web-ui` that a Node serves to a browser on its own origin.
- [`web`](./web/README.md) — the Maia web app: a Next.js application on
  `@vllnt/ui` that a person opens in a browser, signed in with the panel's
  pairing code, reading the Node only through `@maiaos/sdk`.

Desktop is the first graphical product. Desktop and the iOS shell
(`apps/client`) both host `web`'s static export; neither draws a screen of its
own (D-381). The web surface is the local panel above, which a Node serves to a
browser (D-278). Expo Go is not a product or qualification target.

Business mutations must use the protocol registry rather than direct UI,
Tauri, Expo, voice, or agent-extension handlers. The complete voice-first,
single-cockpit, infinite Swarm Canvas, streaming, mobile, and qualification
contract is in
[`docs/clients/architecture.md`](https://maia-os.vllnt.com/en/docs/clients/architecture). See also
[architecture](https://maia-os.vllnt.com/en/docs/architecture) and [roadmap](../ROADMAP.md).
