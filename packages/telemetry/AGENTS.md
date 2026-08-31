# `packages/telemetry` agent guidance

Follow the root [AGENTS.md](../../AGENTS.md). This package is Maia's portable
Effect-native observability boundary.

- Keep the core API runtime-portable. Node-only filesystem behavior belongs in
  the `@maiaos/telemetry/node` export; future browser, Expo, Rust, and Go adapters
  must preserve the record contract without importing Node built-ins.
- Use Effect v4 logger, tracer, metric, scope, batching, and concurrency APIs.
  Do not add `@vllnt/logger`, another logging facade, or an unbounded queue.
- Local collection is the default authority. Remote export is absent until an
  explicit consent, redaction, revocation, retry, and cost contract exists.
- Redact secret-like keys; bound ingestion, each container, total traversal,
  total string data, and encoded bytes; keep record schemas versioned; and
  never record credential values, prompts, file contents, or command output by
  default.
- Allocate a fresh Effect metric registry for each telemetry scope. Create
  metric descriptors through a per-registry factory or scoped service because
  Effect v4 descriptors cache their first registry hooks; do not reuse a
  module-scoped descriptor across runtime scopes. Metric names and attributes
  must be static; frequency inputs must be finite typed enums with
  preregistered words, never arbitrary or user-controlled strings.
- File writers must be private, serialized, rotated, bounded, and non-fatal to
  the product workflow. Tests must prove scope-final flushing and redaction.
