# `services/node` agent guidance

This directory contains Maia's highest-authority local service. Follow the root
[AGENTS.md](../../AGENTS.md), accepted ADRs, and these narrower rules.

## Current truth

- Help, version, and the constrained `--desktop` lifecycle are implemented.
- Desktop mode owns one profile lock, ephemeral per-process credentials,
  an authenticated loopback HTTP/WebSocket Node API, compatibility local IPC,
  readiness, status, shutdown, cleanup, and local observability plus versioned
  SQLite command/event storage and bounded JSONC resolution/atomic user writes.
- The explicit-endpoint `@maiaos/sdk/node` local transport, private connection
  descriptor, durable profile discovery, and CLI status client are implemented.
- Versioned project/repository/workspace/check-out records, real Git repository
  inspection, atomic project registration, explicit repository attachment,
  optimistic revisions, command replay, and receipt lookup are implemented.
  The durable Session/turn ledger uses official Pi RPC as the Darwin Session
  driver and the out-of-process managed worker as the hard-containment path.
  Read
  [Harness boundaries](./src/harness/README.md) and the Session implementation
  before changing activation, recovery, or dispatch. Start intent, receipts,
  events, and the exact provider selection are persisted before launch;
  uncertain launches fail closed without blind replay. Repository and
  Git-common-directory identities are revalidated before every process launch.
  Active runtimes remain Effect-scoped, FiberSet-supervised, XState-modeled,
  capped at eight, and locally traced/metered. Historical migrations and
  compatibility readers preserve legacy durable identities without re-enabling
  old runtimes. Git-worktree provisioning/reconciliation/removal,
  `--background`, and `serve` remain unimplemented.
- Codex CLI vendor executor Sessions are a source candidate: a Session bound
  to a Connection launches the exact authorized `codex app-server` under the
  `codex-session` owner with Maia's read profile (see
  [Harness boundaries](./src/harness/README.md)). Pi RPC retains its separately
  registered compatibility probe and its integration-authorization/process-authority dependencies. Installed
  inventory is filesystem-only. These boundaries do not create, activate, or
  mutate Sessions. Their retained operations are not advertised by CLI help.
  Historical Codex Session qualification records apply only to their exact
  revisions and artifacts; they neither describe the current runtime nor
  authorize managed-Pi execution. Keep the existing
  [ADR-009](../README.md#adr-009) process-authority restrictions: exact durable
  authority, verified helper/interpreter/package identities, bounded resource
  ownership, and positive cleanup evidence. Scanner/config state remains
  non-authoritative. Retained process-authority candidates remain
  release-disabled; removing old Session adapters does not enable them.
  Missing hard-containment or platform evidence fails closed; source tests do
  not grant release, npm provenance, clean-host, or Desktop/native qualification. Configuration operator and migration APIs,
  daemon installation, remote network transport, pairing, and managed hosting
  remain unimplemented.
- Schema v15 source-implements one no-process folder-bound `ExecutionInstance`;
  schema v20 privately source-implements immutable initial Session/Attempt
  placement identity with unavailable process and Worker-lease authority.
  Placement enforcement/relocation, every local or remote provider adapter,
  Docker/OCI integration, and `maia-exec-agent` remain planned and
  unimplemented. The canonical execution gate records the bounded
  2026-08-13 W-1b authorization for W0-W2, W2.5, W3, W4a Vercel Sandbox, W4e
  on the owned master VPS, and only their required real-condition evidence.
  ROADMAP order still requires A0/A1 before A2 and A3-A5 before A6; permission
  is not implementation, proof, enablement, or release qualification. Other
  providers, W5, production deployment, broad spend, destructive cleanup
  beyond exact disposable test resources, and safety bypasses remain outside
  that authorization.

## Boundaries

- The node owns durable user authority; clients use `@maiaos/sdk` and never read
  node storage or supervise agent runtimes directly.
- Desktop may own the first process lifecycle, but product authority remains in
  this process.
- Runtime adapters and model-authored work execute out of process. Never import
  the Pi SDK, UI code, Tauri APIs, or provider credentials here.
- Every process launched by the node must be registered with the shared
  Effect-scoped resource manager. Runtime, Git, PTY, worker, helper, and future
  sandbox trees expose bounded owner IDs and report CPU, RSS/peak RSS, process
  count, handles/file descriptors, I/O where supported, wall time, exit, and
  cleanup state. The same registration owns admission, limits, process-tree
  termination, metrics, traces, and durable policy receipts; adapters may not
  create private polling loops or monitoring-only shadow ownership.
- Monitoring must cover descendants, declare platform support honestly, and
  prove sampling/enforcement/cleanup races on every supported OS. A runtime is
  structured-unsupported where Maia cannot prove the requested hard ownership
  and accounting. ADR-009's macOS compatibility exceptions are limited to
  `cooperative_multi_pgid` for the exact official Codex and Claude Code
  adapters (each launches only the binary its active integration authorization
  vouches; Claude Code launches a Maia-owned snapshot of the approved `claude`)
  and `vouched_runtime` for the exact Git adapter. Both state their cooperative/
  non-malicious assumptions and lack of survivor guarantee, are independently
  revocable, and never admit untrusted work. Missing measurements never become zero or an
  implicit allow decision, and no path falls back to Node numeric PID/PGID
  signalling.
- Desktop may use the authenticated HTTP/WebSocket Node API bound only to
  `127.0.0.1`. Loopback reachability never substitutes for authentication,
  authorization, or origin/authority validation. Keep discovery descriptors and
  credentials owner-private; product clients use the public SDK boundary.
  Retain compatibility user-only IPC until migration and negative tests pass.
  This permission does not establish release or security qualification.
  Remote listeners require an accepted threat model, pairing, authentication,
  revocation, TLS, recovery, and negative tests.
- Keep SQLite, transports, runtimes, clocks, identity, and service installation
  behind explicit ports. Public contracts remain in `@maiaos/protocol`.
- Keep node-only types co-located with their bounded context. Use a focused
  `policy.ts` only for limits/defaults shared by multiple modules in that
  context; do not introduce a node-global constants or types barrel.
- Application, storage, repository/platform adapters, and runtime composition
  are sub-boundaries inside a product context, not package-root source piles.
  Colocate tests with the owned module and track every remaining oversized
  multi-responsibility module in
  [SOURCE_ORGANIZATION.md](../../packages/README.md#source-organization).

## Effect and XState

- Use Effect for non-trivial I/O workflows, typed failures, scoped resources,
  cancellation, retry/timeout policy, services, and telemetry.
- Use the exact pinned Effect v4 prerelease and the
  [`src/telemetry`](./src/telemetry/README.md) scope and its rules; do not add a
  parallel logger, tracer, metric registry, Promise runner, or signal handler.
- Process entry uses `NodeRuntime.runMain`. Runtime resources use Effect scopes,
  and named `Effect.fn` boundaries must remain useful in local traces.
- Use bounded Effect `Queue` for competing workers, `Semaphore` for admission,
  and `FiberSet` for dynamic scoped fibers. External-client fanout uses one
  bounded queue per attachment with non-blocking offer; a full queue produces
  an explicit lag/gap receipt and disconnect so that client resumes from its
  durable cursor. Use `PubSub` only when every internal subscriber's
  backpressure behavior is safe and proven. Never treat live fanout as durable
  truth.
- Give every concurrent edge record/byte capacity, overflow and fairness
  semantics, deadline, shutdown/drain behavior, and queue-depth/saturation/
  wait-time telemetry. Direct unary handlers stay direct when a queue would add
  only overhead.
- Use XState when a lifecycle has multiple legal states, concurrency, waiting,
  interruption, recovery, externally visible transitions, or meaningful event
  races. XState owns the legal/race topology; Effect owns the fibers, competing
  work, interruption, deadlines, supervision, queues, resources, and typed
  failures that produce machine events.
- Keep state-machine actions thin: invoke Effect-owned services and translate
  typed outcomes into events. Do not duplicate state between an XState machine
  and an Effect service. Do not reimplement a qualifying lifecycle with boolean
  flags, reducers, manual status `switch` statements, or parallel retry/timeout/
  cleanup logic.
- Pure parsing, validation, mapping, and domain calculations stay plain
  TypeScript. Do not add framework wrappers where they add no semantic value.
- The first real node lifecycle must model at least startup, readiness,
  draining, stop, and failure explicitly and prove invalid transitions.

## Proof floor

- Test command behavior and error contracts at the unit boundary.
- Test the built executable whenever its process contract changes.
- Test SQLite behavior against real SQLite, HTTP/WebSocket behavior over real
  authenticated loopback connections, and retained IPC behavior over a real
  user-scoped socket or named pipe.
- Add crash, cancellation, duplicate-command, malformed-input, permission, and
  cleanup cases as each boundary activates.
- Measure the budgets owned by [ROADMAP.md](../README.md#node-roadmap); never substitute a
  mock or a documentation assertion for real-boundary evidence.
- Assert that credentials and sensitive fields never enter readiness,
  observability files, process arguments, or error payloads.
