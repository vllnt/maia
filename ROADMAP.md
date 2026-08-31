# Roadmap

This file distinguishes observed implementation from candidate and planned work. Source presence alone does not qualify a feature.

## Status vocabulary

- **Implemented:** callable in the current foundation and covered at its useful boundary.
- **Candidate:** source exists, but the public release surface or production evidence is incomplete.
- **Blocked:** a required contract or boundary is unresolved.
- **Planned:** design direction only.

## Implemented foundation

### Protocol and local control plane

- Effect schemas and runtime validation for the current protocol registry.
- Local IPC envelopes, bounded framing, typed errors, and loopback discovery.
- SQLite-backed projects, workspaces, sessions, turns, receipts, terminal records, and selected orchestration projections.
- JSON-first CLI help with implemented versus source-candidate classifications.
- Strict shared TypeScript and ESLint configuration.

### First-party agent

- `maia agent` based on official `@mariozechner/pi-coding-agent` packages.
- Interactive, text-print, and JSON-event modes.
- Maia-owned auth/model home under `~/.maia/agent`.
- No ambient external agent-resource discovery.
- Reviewed built-in destructive-command guard.
- Explicit digest-pinned project extension and skill loading from `.maia/maia.json`.
- Deterministic `AGENTS.md` context loading and isolated Pi session storage.
- Versioned, bounded NDJSON managed-worker protocol with an in-memory Pi session, durable-history input, idempotent request handling, and interruption tests.

### CLI contract cleanup

- Runtime selection is removed from `session create`; the client selects Pi internally.
- Legacy Codex and `pi-rpc` integration and runtime-discovery families are not advertised by CLI help or routed by the CLI.
- `maia agent extension digest` provides the activation digest for project resources.

## Candidate

These areas have meaningful source and tests but are not complete release claims:

- execution worktrees, checkpoints, placements, and relocation;
- durable Runs, Tasks, Dispatches, questions, and mailboxes;
- live terminal controller leases and recovery;
- node packaging, native process ownership, monitoring, and telemetry;
- desktop and web projections.

Candidate commands remain classified as such in `maia help --json`.

## Blocked

### Managed Pi worker activation

The durable node-to-agent path still contains imported compatibility implementation. It must not become a public multi-runtime contract.

The official-Pi worker executable and transport contract now exist, and node session code depends on a neutral managed-Pi service boundary. Production activation still uses a transitional adapter over imported `pi-rpc` code.

Completion requires:

1. launch the packaged worker through the managed process layer with exact artifact authority;
2. map Maia session/turn identity and durable history to worker state without exposing worker leases;
3. finish interruption and crash reconciliation across the process boundary;
4. delete Codex, installed-harness, and `pi-rpc` activation implementations after migration tests preserve durable data;
5. collapse protocol runtime/profile variants into fixed Pi semantics;
6. prove CLI, SDK, node, events, and receipts agree in contract tests.

### Release qualification

No npm release is qualified until packed artifacts, generated notices/SBOMs, clean-host install, startup, fault, recovery, and documentation checks pass with recorded evidence.

## Planned delivery order

### 1. Protocol

- Collapse compatibility runtime/profile variants into one Pi agent contract.
- Retain old database migrations only where required to read existing state.
- Mechanically check every operation exposure against the registry.

### 2. CLI and SDK

- Complete the CLI as the first client.
- Keep JSON bounded and stable; keep diagnostics on stderr.
- Add preview and confirmation flows for every consequential mutation.

### 3. Node and Pi worker

- Replace imported activation code with the official-Pi worker adapter.
- Make interruption, retry, idempotency, event ordering, and cleanup observable.
- Prove restart recovery without replaying completed model work.

### 4. Orchestration and A2A

- Qualify Tasks, Runs, workers, leases, mailboxes, and artifacts.
- Map each accepted A2A task to one durable Maia task while preserving both identities.
- Keep MCP limited to tools and context, never task truth or Factory ownership.

### 5. Voice

- Expose only registry operations allowed by voice policy.
- Default to no raw audio retention and opt-in transcript persistence.
- Require the same confirmation and receipts as CLI and API.

### 6. Desktop and mobile

- Build replaceable projections after server and orchestration correctness.
- Never let cached client state invent authority, health, or lifecycle state.

## Release gates

A release candidate must pass:

```sh
pnpm check:quality
pnpm test
```

It must also prove:

- clean packed artifacts and provenance;
- no committed secrets or runtime state;
- operation registry, CLI, SDK, and node agreement;
- deterministic clocks, identifiers, transports, and worker layers in tests;
- no legacy runtime-selection surface in shipped help or documentation;
- rollback and recovery instructions for every consequential migration.
