# References

Checked on 2026-08-31. These projects and specifications inform architecture only; their code was not copied into MaiaOS.

## Official specifications and platform docs

- [A2A Protocol v1 specification](https://a2a-protocol.org/v1.0.0/specification/): Agent Cards, messages, tasks, artifacts, protocol bindings, streaming, and security.
- [A2A official repository](https://github.com/a2aproject/A2A): normative proto and project governance.
- [Pi monorepo](https://github.com/badlogic/pi-mono): official `@mariozechner/pi-*` packages and SDK sources.
- [Pi coding-agent SDK guide](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/sdk.md): session creation, runtime replacement, events, tools, and RPC mode.
- [OpenAI Realtime API](https://platform.openai.com/docs/api-reference/realtime): WebRTC calls, audio sessions, events, and function tools.
- [OpenAI Realtime call creation](https://developers.openai.com/api/reference/typescript/resources/realtime/subresources/calls/methods/create): server-side SDP exchange.
- [Tailscale Serve CLI](https://tailscale.com/docs/reference/tailscale-cli/serve): tailnet-only HTTPS reverse proxy.
- [Expo Audio](https://docs.expo.dev/versions/latest/sdk/audio/): microphone permissions, audio sessions, and background behavior.
- [Expo project creation](https://docs.expo.dev/get-started/create-a-project/): current Expo Router bootstrap.
- [Tauri project creation](https://v2.tauri.app/start/create-project/): Tauri app/bootstrap lifecycle.
- [Turborepo create-turbo](https://turborepo.dev/docs/reference/create-turbo): workspace bootstrap and options.

## Reference products

### Hermes Agent

- Repository: [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)
- Useful pattern: a real CLI/TUI product first, with a separate headless server/gateway for remote clients.
- Useful pattern: profiles, doctor/status, sessions, skills, cron, pairing, and explicit operational commands.
- Maia decision: keep the CLI-first usability, but start with a much smaller operation catalog and one authoritative server contract.

### Tool3

- Repository: [pingdotgg/tool2](https://github.com/pingdotgg/tool2)
- Useful pattern: server owns execution and clients share a non-visual connection runtime and typed Effect contract.
- Useful pattern: web, desktop, and mobile remain clients of one execution boundary; provider processes stay server-side.
- Useful pattern: Tailscale pairing for remote clients.
- Maia decision: adopt typed shared contracts, client/server authority, and connection supervision; do not copy its provider or UI architecture.

## Legacy repositories

The following are references only and are not migration sources for the greenfield baseline:

- `vllnt/maia-os`
- `vllnt/harness`
- `vllnt/pi-config`

Any future port must identify the exact source commit, license/provenance, tests, and reason it is better than a clean implementation on official Effect/Pi APIs.

