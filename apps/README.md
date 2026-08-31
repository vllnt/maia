# Applications

Applications are replaceable clients of Maia's protocol. They do not own durable control-plane truth.

- [`cli`](./cli/README.md) — reference client and first complete product surface.
- [`client`](./client/README.md) — shared graphical client shell.
- [`desktop`](./desktop/README.md) — desktop packaging and native boundary.
- [`site`](./site/README.md) — public web surface.

Business mutations must use the protocol registry rather than direct UI, Tauri, Expo, voice, or agent-extension handlers. See [`ARCHITECTURE.md`](../ARCHITECTURE.md) and [`ROADMAP.md`](../ROADMAP.md).
