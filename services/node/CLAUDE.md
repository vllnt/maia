# `services/node` rules

Follow the root [AGENTS.md](../../AGENTS.md) and these narrower rules. Maia
Node is the highest-authority service: durable user authority, Sessions,
workers, receipts and event order live here.

Read before changing: the [Node README](./README.md), the
[Node architecture](https://maia-os.vllnt.com/en/docs/maia-node/architecture),
[harness boundaries](./src/harness/README.md), the
[telemetry scope](./src/telemetry/README.md) and the
[decision log](https://maia-os.vllnt.com/en/docs/decisions).

## Boundaries

- The Node never depends on `@maiaos/cli` at run time; the edge points one
  way. The worker MCP runs the CLI bundle the Node's build copies beside its
  own, and release verify refuses a packed Node that lists the CLI.
- Clients use `@maiaos/sdk`. They never read Node storage or supervise agent
  runtimes. Whoever starts the process (the operator runs `maia-node`, or a
  background service does), product authority stays in this process.
- Runtime adapters and model-authored work execute out of process. Never import
  the Pi SDK, UI code, Tauri APIs or provider credentials here.
- Keep SQLite, transports, runtimes, clocks, identity and service installation
  behind explicit ports. Public contracts stay in `@maiaos/protocol`.
- An operator or coordinator request with a feature descriptor goes through
  `application/handlers/feature-handlers.ts`: one context-preserving adapter per
  registered Node handler, which forwards the command ID and any attached
  credential, selects the executor's services and fails closed when one is not
  composed. Undescribed methods keep explicit routes in
  `application/requests/control-request.ts` until their descriptors land.
- Persist start intent, receipts, events and the exact provider or account
  selection before a launch. An uncertain launch fails closed and is never
  replayed blindly. Revalidate repository and Git-common-directory identities
  before every process launch.
- The HTTP/WebSocket Node API binds to `127.0.0.1`. The private-network reach
  listener (D-230) is the one exception: one private IPv4 address and an
  explicit port, opened from a stored setting that a person previews and
  confirms, accepting the operator's bearer or a pairing secret over HTTP
  without TLS (D-238).
  Loopback or private reachability never substitutes for authentication,
  authorization or origin and authority validation. Keep discovery descriptors
  and credentials owner-private. Reach prerequisites and where each stands:
  TLS is decided (D-238: cleartext HTTP on the private ranges, TLS before a
  public release); recovery is SSH to the Node plus a bind that fails to open
  leaving loopback serving; negative tests are present; the credential is the
  operator's bearer or a paired client's scoped, revocable credential (N3,
  P1-10); the threat model is the reach section of `.github/SECURITY.md`. Reach and
  pairing changes come from loopback or over SSH, never from the
  private-network listener. Pairing stores digests of the code and credential
  alone, binds a credential to one client ID and one role, derives the role
  gate from the protocol registry and fails closed for an unregistered method.
- Keep Node-only types in their bounded context. Use a focused `policy.ts` only
  for limits shared by several modules of one context; no Node-global constants
  or types barrel. Application, storage, adapters and runtime composition are
  sub-boundaries inside a product context. Colocate tests and follow the
  [source organization contract](../../docs/contributing/source-organization.mdx).

## Processes and containment

- Register every process the Node launches with the shared Effect-scoped
  resource manager. Runtime, Git, PTY, worker and helper trees expose bounded
  owner IDs and report CPU, RSS and peak RSS, process count, handles or file
  descriptors, I/O where supported, wall time, exit and cleanup state. That
  registration owns admission, limits, tree termination, metrics, traces and
  durable policy receipts. Adapters never add private polling loops or
  monitoring-only shadow ownership.
- Monitoring covers descendants, declares platform support honestly and proves
  sampling, enforcement and cleanup races on every supported OS. Where Maia
  cannot prove the requested hard ownership and accounting, the runtime is
  structured-unsupported. Missing measurements never become zero or an implicit
  allow, and nothing falls back to numeric PID/PGID signalling.
- The process manager, not its caller, selects the containment tier
  ([process tiers](https://maia-os.vllnt.com/en/docs/decisions#d-018),
  [Linux host](https://maia-os.vllnt.com/en/docs/decisions#d-019)). Keep exact durable
  authority, verified helper, interpreter and package identities, bounded
  resource ownership and positive cleanup evidence. Scanner and configuration
  state stay non-authoritative.
- macOS compatibility exceptions are limited to `cooperative_multi_pgid` for the
  exact official Codex and Claude Code adapters, the Maia agent and pi
  executors and the ACP entries (each launches only the binary its
  integration authorization vouches; Claude Code launches a Maia-owned
  snapshot of the approved `claude`; the Maia agent launches the approved
  `maia` as `maia agent --rpc` and pi the approved `pi` as `pi --mode rpc`,
  D-447; an ACP entry launches its approved command with the entry's server
  arguments, H4) and
  `vouched_runtime` for the exact Git
  adapter and, for the `secret-store` owner alone, the exact
  `/usr/bin/security` ([D-139](https://maia-os.vllnt.com/en/docs/decisions#d-139); admitted only
  with arguments `-i`, an empty environment, piped stdin and no caller-chosen
  path). These state their
  cooperative, non-malicious assumptions and lack of survivor guarantee, are
  independently revocable and never admit untrusted work.
- On Linux the `secret-store` owner alone may launch the exact
  `/usr/bin/systemd-creds` in the `hard_containment` tier
  ([D-155](https://maia-os.vllnt.com/en/docs/decisions#d-155)), with one of three fixed argument
  lists, an empty environment, piped stdin and working directory `/`. The
  layer treats the tool as optional.
- Missing hard-containment or platform evidence fails closed. Source tests do
  not grant release, npm provenance, clean-host or Desktop/native
  qualification. Retained process-authority candidates stay release-disabled;
  removing old Session adapters does not enable them. Historical Codex Session
  qualification records apply only to their exact revisions and artifacts and
  never authorize managed-Pi execution. The bounded execution authorization of
  2026-08-13 is recorded in the [decision log](https://maia-os.vllnt.com/en/docs/decisions#d-060).

## Effect and XState

- Use Effect for non-trivial I/O workflows, typed failures, scoped resources,
  cancellation, retry and timeout policy, services and telemetry. Use the exact
  pinned Effect 4 release and the telemetry scope; never add a parallel
  logger, tracer, metric registry, Promise runner or signal handler.
- Process entry uses `NodeRuntime.runMain`. Runtime resources use Effect
  scopes, and named `Effect.fn` boundaries stay useful in local traces.
- Use a bounded `Queue` for competing workers, `Semaphore` for admission and
  `FiberSet` for dynamic scoped fibers. External-client fan-out uses one
  bounded queue per attachment with a non-blocking offer; a full queue produces
  an explicit lag or gap receipt and a disconnect, so the client resumes from
  its durable cursor. Use `PubSub` only where every internal subscriber's
  backpressure is proven safe. Live fan-out is never durable truth.
- Give every concurrent edge record and byte capacity, overflow and fairness
  semantics, a deadline, shutdown and drain behavior, and queue-depth,
  saturation and wait-time telemetry. Direct unary handlers stay direct when a
  queue would add only overhead.
- Use XState when a lifecycle has several legal states, concurrency, waiting,
  interruption, recovery, externally visible transitions or meaningful event
  races. XState owns the legal and race topology; Effect owns fibers, competing
  work, interruption, deadlines, supervision, queues, resources and the typed
  failures that produce machine events.
- Keep machine actions thin: invoke Effect services and translate typed
  outcomes into events. Never duplicate state between a machine and an Effect
  service, and never rebuild a qualifying lifecycle with boolean flags,
  reducers, manual status `switch` statements or parallel retry, timeout or
  cleanup logic.
- Pure parsing, validation, mapping and domain calculations stay plain
  TypeScript.
- The Node lifecycle models at least startup, readiness, draining, stop and
  failure explicitly and proves invalid transitions.

## Proof floor

- Test command behavior and error contracts at the unit boundary.
- Test the built executable whenever its process contract changes.
- Test SQLite against real SQLite and HTTP/WebSocket over real authenticated
  loopback connections.
- Add crash, cancellation, duplicate-command, malformed-input, permission and
  cleanup cases as each boundary activates.
- Measure each stated budget at the real boundary; never substitute a
  mock or a documentation assertion for real-boundary evidence.
- Assert that credentials and sensitive fields never reach readiness,
  observability files, process arguments or error payloads.
