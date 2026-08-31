# `@maiaos/local-ipc` rules

Follow the root [AGENTS.md](../../AGENTS.md). This package owns only the pure,
host-platform compatibility contract for locating one Maia node's local IPC
artifacts.

- Keep the package free of runtime dependencies, I/O, mutable process state,
  credentials, transports, service supervision, and durable authority.
- Export plain path/location values only. Protocol schemas remain in
  `@maiaos/protocol`; authenticated filesystem and IPC operations remain in
  `@maiaos/sdk/node` and `maia-node`.
- The profile grammar, platform root choice, profile hash, and runtime artifact
  filenames are one compatibility unit. Change them together and add exact
  cross-platform fixtures.
- Keep environment and operating-system reads in the current-process adapter;
  the core resolver accepts explicit values so tests stay deterministic.
- Do not add Effect or XState here: resolution is synchronous pure mapping and
  validation with no lifecycle, resource, or concurrency semantics.
