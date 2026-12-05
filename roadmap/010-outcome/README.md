## Outcome

**From one place, I drive all my coding agents and their Sessions, across every machine and
server I run, from the CLI, the Desktop app, my phone, or a bot that I allow in.**

One list and one inbox hold every Session on every connected Node, and a person can start, read,
steer, stop, fork and move a Session from any client. The milestones below deliver it: M1 any
harness (Claude Code, Codex, Pi, any Agent Client Protocol agent) on one contract, M2 many runners,
M3 zero-downtime updates, M4 CLI and MCP control for people and bots (a bot proposes, a person
confirms), M5 Desktop (Tauri), M6 mobile (Expo), M7 always-on agents, M8 third-party extensions
(D-114). Desktop and mobile are projections of Node operations, never their own authority.

Non-negotiables, in every slice:

- The Node is the source of truth; clients cache nothing as authority.
- Consequential mutations follow preview, confirm, compare-and-set with idempotency, then receipt.
- The Node binds to loopback by default. Private-network reach never replaces Maia
  authentication; nothing is publicly exposed by default.
- `packages/protocol` is the one operation contract; every surface is generated from it or checked
  against it.
- No agent, bot or child Session gets more access than the principal that created it.
- Effect throughout the TypeScript code; canary is the only release channel (D-202).
- A new dependency, protocol or hosted service needs an approved decision that names it.

