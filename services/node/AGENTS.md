# `services/node` agent guidance

This directory contains Maia's highest-authority local service. Follow the root
[AGENTS.md](../../AGENTS.md), accepted ADRs, and these narrower rules.

## Current truth

- Help, version, and the constrained `--desktop` lifecycle are implemented.
- Desktop mode owns one profile lock, an ephemeral per-process local credential,
  authenticated local IPC, readiness, status, shutdown, cleanup, and local
  observability plus versioned SQLite command/event storage and bounded JSONC
  resolution/atomic user writes.
- The explicit-endpoint `@maiaos/sdk/node` local transport, private connection
  descriptor, durable profile discovery, and CLI status client are implemented.
- Versioned project/repository/workspace/check-out records, real Git repository
  inspection, atomic project registration, explicit repository attachment,
  optimistic revisions, command replay, and receipt lookup are implemented.
  Schema v6 implements the durable session/turn ledger plus two-phase Codex
  activation. Start intent, receipt, event, and queued mapping commit before
  process launch; ready mappings retain the exact native thread/session/version
  only after `thread/name/set` proves an empty native thread is materialized,
  and restart through `thread/resume`; uncertain launches fail closed without
  replay. Repository and Git-common-directory identities are revalidated before
  every process launch. Active runtimes are Effect-scoped, FiberSet-supervised, XState-modeled,
  capped at eight, and locally traced/metered. Git-worktree provisioning/reconciliation/removal,
  `--background`, and `serve` remain unimplemented.
- The bounded Codex App Server compatibility probe is implemented through the
  authenticated node protocol on macOS and Linux. It validates the
  server-reported exact version, completes initialize/initialized plus
  read-only account protocol acknowledgement, and owns output/deadline bounds
  plus bounded process-group cleanup. That existing path predates
  [ADR-009](../README.md#adr-009)
  and is not hard-containment evidence. The same adapter now implements durable
  `thread/start`, materialization acknowledgement, and exact-thread
  `thread/resume` on macOS/Linux. Windows remains structured-unsupported until
  lifetime tree ownership is proven. A source-implemented turn candidate now
  persists revision-guarded `turn.send` before runtime wake, dispatches one
  queued turn through the exact native thread, and exposes bounded `turn.show`
  lifecycle/content projections. It is not release-qualified or enabled.
  ADR-009 D2 source-selects `cooperative_multi_pgid` for official Codex and
  `vouched_runtime` for Git. H2 source-qualifies the exact ordinary Darwin-arm64
  composition: layer acquisition verifies the embedded sibling helper and
  process consumers remain denied before native preparation unless exact durable
  authority admits them. Its current G2 record applies only to revision
  `e7f784b4aa567d19311235d729b047f96c9dfc7c` and that bound artifact; prior
  records remain exact-artifact historical evidence. Schema v11
  source-implements the private SQLite plan/authorization/permit storage for
  ADR-009 and binds current rows plus revision-fenced permits to Darwin Codex
  process-manager launches. The protocol/SDK/CLI plan/apply/status/remove
  candidate and its built lifecycle are source-qualified but release-disabled.
  E1 source-qualifies the exact authorized `codex-probe` and `codex-session`
  migration from the source node consumer modules through the exact built helper
  at revision
  `54fb0400793507017c0f3f4c2b11a227f2c180b1`, including descendant observation,
  synthetic interruption, shutdown/cleanup, races, restart fencing, and default
  denial without a model runtime or model turn. E2 source-qualifies exact
  repository inspection through the fixed system-Git `vouched_runtime` target
  at revision `c29f1166932a837f7482e2f46bb155b573006bad`, including per-spawn
  identity revalidation, bounds, hostile-path denial, cleanup fencing, and no
  numeric PID fallback. Scanner/config state remains non-authoritative, and no
  product consumer is enabled. The current-source authorized one-turn
  real-Codex lifecycle is source-qualified at revision
  `d85d059ce7db15fd054fa5752414c9542496fb61`; the active-node-crash subcase
  remains blocked on unavailable strong containment. The bounded repository
  coding-task gate is separately source-qualified at revision
  `8f590e8865289b1d43deb6a6ddd2bb3c67e5b242` through private test-only
  `workspace-write` authority, exact-file/diff evidence, lost-response replay,
  restart-stable receipt/events, host-sampled resource accounting, and observed
  cleanup. A1 npm tarball closure, integrity/provenance, carried-helper identity,
  and clean-host evidence remain open. The retained H2 manifest's app/DMG gates
  move to later Desktop/native qualification. Turn approvals, attachments,
  steering/interruption, and broader model-task
  execution remain unimplemented.
  Configuration operator and migration APIs, daemon installation, remote
  network transport, pairing, and managed hosting also remain unimplemented.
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
  `cooperative_multi_pgid` for the exact official Codex adapter and
  `vouched_runtime` for the exact Git adapter. Both state their cooperative/
  non-malicious assumptions and lack of survivor guarantee, are independently
  revocable, and never admit untrusted work. Missing measurements never become zero or an
  implicit allow decision, and no path falls back to Node numeric PID/PGID
  signalling.
- Desktop mode uses user-only IPC and opens no TCP listener. Remote listeners
  require an accepted threat model, pairing, authentication, revocation, TLS,
  recovery, and negative tests.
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
- Use the exact pinned Effect v4 prerelease and `@maiaos/telemetry`; do not add a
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
- Test SQLite behavior against real SQLite and IPC behavior over a real
  user-scoped socket or named pipe.
- Add crash, cancellation, duplicate-command, malformed-input, permission, and
  cleanup cases as each boundary activates.
- Measure the budgets owned by [ROADMAP.md](../README.md#node-roadmap); never substitute a
  mock or a documentation assertion for real-boundary evidence.
- Assert that credentials and sensitive fields never enter readiness,
  observability files, process arguments, or error payloads.
