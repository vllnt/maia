# Packages

- [`agent-harness`](./agent-harness/README.md) — official Pi-based `maia agent` runtime.
- [`protocol`](./protocol/README.md) — operation registry, schemas, errors, events, and receipts.
- [`sdk`](./sdk/README.md) — typed clients for the protocol.
- [`local-ipc`](./local-ipc/README.md) — bounded local transport.
- [`client-core`](./client-core/README.md) — reusable client projections.
- [`platform-services`](./platform-services/README.md) — platform adapters.
- [`telemetry`](./telemetry/README.md) — bounded observability primitives.

Packages remain cohesive and are extracted only for real consumers. Effect is the default application runtime. See [`ARCHITECTURE.md`](../ARCHITECTURE.md).
