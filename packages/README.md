# Packages

- [`agent`](./agent/README.md) — official Pi-based `maia agent` runtime.
- [`protocol`](./protocol/README.md) — operation registry, schemas, errors, events, and receipts.
- [`sdk`](./sdk/README.md) — typed clients for the protocol.
- [`client-core`](./client-core/README.md) — reusable client projections.

Desktop platform adapters live with their only consumer in
[`apps/client/src/platform/desktop`](../apps/client/src/platform/desktop/README.md).
Bounded observability lives with its only consumer in
[`services/node/src/telemetry`](../services/node/src/telemetry/README.md).

Packages remain cohesive and are extracted only for real consumers. Effect is the default application runtime. See [`ARCHITECTURE.md`](../ARCHITECTURE.md).

## Source organization

The [scope-first source organization contract and remediation plan](../docs/source-organization.md)
own folder boundaries, export-only indexes, colocated tests, platform exceptions,
ESLint enforcement and incremental migration acceptance. It applies within the
existing packages; it does not add package layers or change runtime authority.
[R0a in the roadmap](../ROADMAP.md#r0a--scope-first-organization-and-architecture-remediation)
sequences the work. Existing layout errors remain visible until migrated; a
source-present implementation is not automatically verified or release-qualified.
