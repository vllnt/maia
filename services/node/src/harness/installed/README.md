# Installed harness detection

This directory detects only the explicit `codex`, `cursor-agent`, `grok`,
`vibe` / `mistral-vibe`, and `pi` executable names. It never inventories PATH, reads
credentials, inspects authentication, trusts the current workspace, selects a
runtime, or grants execution authority.

The filesystem-only `scanInstalledHarnesses` observation is the public-ready
internal inventory. It uses one immutable PATH snapshot supplied at
construction, never a request, project, or live `process.env` reread. The scan
resolves the closed catalog with concurrency two, a three-second whole-scan
deadline, fail-closed first-shadow handling, and redacted
detected / not_detected / unsupported / indeterminate results. Batch telemetry
records the Effect-measured started and completed catalog lookups, not catalog
length or unmeasured filesystem candidate checks. The scanner's scoped Effect
layer also owns one node-lifetime, four-slot native-filesystem admission bound
across every request while retaining the two-lookups-per-scan bound. Admission
has no waiting queue and a zero-millisecond producer wait: when all four slots
are occupied, the caller receives the fixed ordered five-item
`indeterminate` / `deadline_exceeded` projection and batch telemetry records
the distinct `saturated` outcome. Telemetry reports only bounded outstanding,
supervised, and saturation counts plus the fixed capacity/deadline; it contains
no PATH, executable path, filesystem identity, or caller identity.

A slot is released only by the actual native Promise settlement callback, not
by request-fiber timeout or interruption. Effect `Deferred` values isolate each
request awaiter, and a scoped `FiberSet` supervises settlement waiters while the
node is running. This narrow Promise-to-Effect callback bridge is required
because the Node `lstat` / `realpath` / `stat` / `access` promises used here do
not accept Effect's `AbortSignal`; wrapping the work only in `Effect.promise`
would return a permit when the Effect fiber exits even though native work is
still unresolved. No Promise race, raw timer, daemon fiber, detached Effect
fiber, local queue, or alternate scheduler is used.

Scanner shutdown never waits indefinitely for non-abortable native work. Its
bounded finalizer first emits `settled` when no operation remains or
`cleanup_unavailable` with the exact remaining admitted/supervised counts, then
the scoped `FiberSet` interrupts only its waiters. Any already-started native
Promise remains represented by its closed-over admission record and releases
the slot only when it really settles; process exit is the final cleanup
boundary. Per-item observations are logged only after the final batch outcome
is known, so a partial completion that then exceeds the deadline emits only
`deadline_exceeded` item logs. The scan does not execute `--version`, call the
version runner or resource manager, inspect credentials, persist state, cache,
select, authorize, or launch a process.

The existing version-probe detector remains internal, default-disabled, and
behaviorally compatible. Implemented probe bounds are 64 absolute PATH entries
and 16 KiB of PATH input; two concurrent probes; four processes and 4 KiB of
combined output per injected probe (eight processes and 8 KiB aggregate); two
seconds per probe; and seven seconds for the batch. Probe requests use `/` as
their working directory, no shell, ignored standard input, and exactly `CI`,
`LANG`, `LC_ALL`, `NO_COLOR`, and the controlled `PATH`. Cursor also receives
`NODE_COMPILE_CACHE=/dev/null` so its wrapper does not require `HOME`. Codex,
Cursor, Mistral Vibe, and Pi use `--version`; Grok uses `version --json`.
Output is reduced to a bounded version token, while results and observability
omit executable paths and raw output.

Resolution and deterministic catalog transforms remain plain TypeScript where
they are synchronous. Filesystem work, concurrency, admission, deadlines,
interruption, supervision, and cleanup truth are Effect-owned; an injected
runner is the only process seam and is unused by the inventory scan. That
runner must revalidate the resolved path, device, and inode at its registered
launch boundary before any probe can run.
The production probe layer currently launches no harness and truthfully reports
a detected executable with unavailable process authority. Tests use injected
executors to prove the generic workflow without broadening accepted authority.

No file here is exported from `@maiaos/node`, registered as a node handler, or a
public/release-qualified surface. See [the parent boundary](../README.md),
[architecture](../../../../README.md#architecture),
[execution](../../../../README.md#execution), and
[ADR-009](../../../../README.md#adr-009).
