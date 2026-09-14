# Packages

- [`agent`](./agent/README.md) — official Pi-based `maia agent` runtime.
- [`protocol`](./protocol/README.md) — operation registry, schemas, errors, events, and receipts.
- [`sdk`](./sdk/README.md) — typed clients for the protocol.
- [`client-core`](./client-core/README.md) — reusable client projections.
- [`telemetry`](./telemetry/README.md) — bounded observability primitives.

Desktop platform adapters live with their only consumer in
[`apps/client/src/platform/desktop`](../apps/client/src/platform/desktop/README.md).

Packages remain cohesive and are extracted only for real consumers. Effect is the default application runtime. See [`ARCHITECTURE.md`](../ARCHITECTURE.md).
