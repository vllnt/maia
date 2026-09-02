# Applications

Applications are replaceable clients of Maia's protocol. They do not own
durable control-plane truth.

- [`cli`](./cli/README.md) — reference client and first complete product surface.
- [`client`](./client/README.md) — one shared Expo product application for the
  Tauri-hosted Desktop renderer and native iOS/Android builds.
- [`desktop`](./desktop/README.md) — macOS-first Tauri packaging and narrow
  native boundary.
- [`site`](./site/README.md) — public documentation and marketing only.

Desktop is the first graphical product. Mobile follows from the same
`apps/client` application. There is no standalone web control application: the
Expo web export is local Tauri content and a headless test artifact. Expo Go is
not a product or qualification target.

Business mutations must use the protocol registry rather than direct UI,
Tauri, Expo, voice, or agent-extension handlers. The complete voice-first,
single-cockpit, infinite Swarm Canvas, streaming, mobile, and qualification
contract is in
[`docs/clients/architecture.md`](../docs/clients/architecture.md). See also
[`ARCHITECTURE.md`](../ARCHITECTURE.md) and [`ROADMAP.md`](../ROADMAP.md).
