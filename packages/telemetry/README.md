# `@maiaos/telemetry`

> **Publication status:** Source-implemented candidate, canary-only. npm
> canaries use the `canary` dist-tag for installation evidence and remain
> `releaseQualified: false`. No stable version is released. npm automatically
> creates a `latest` tag on first publication even with `--tag canary`; that tag
> points only to an unqualified canary and is not a stable-release claim.

The Effect v4-native observability facade for Maia applications, services, and
packages. It replaces the previous `@vllnt/logger` adapter; Maia does not retain
that external dependency.

The source manifest remains `0.0.0`; release tooling prepares an exact canary
version only in an isolated pack copy.

The portable export provides one scoped layer that records:

- structured Effect logs;
- named Effect spans, including outcome, duration, hierarchy, attributes, and
  bounded events;
- periodic and final Effect metric snapshots.

All records are versioned NDJSON, tagged with a component, bounded, and
redacted by key. Logs and traces pass through byte- and count-bounded dropping
Effect queues; saturation is summarized, writer calls are time-bounded, and a
sink defect cannot fail the product scope. A writer is injected so the same
instrumentation can target a local file, stderr, a desktop live view, or a
future consented exporter without changing package code.

Exporter delivery runs with Effect tracing disabled to prevent recursive
self-observation. The Node file adapter registers each accepted batch with its
six-batch physical writer before awaiting it; three slots are reserved for
final log, trace, and metric delivery. It opens one validated private file
handle for each batch while retaining per-record rotation checks.

Expandable structured log fields use a `Map<string, unknown>`. Map iteration,
arrays, metric snapshots, trace attributes, and span events are capped before
encoding. One record also shares a 512-value traversal budget, a 64 KiB string
budget, a seven-level depth bound, and a 64 KiB encoded bound. Span attributes
and events share a per-span traversal budget and are normalized when received,
not only when a span ends. Their drop counters also count redacted or truncated
inputs. Link payloads are counted and discarded because Maia does not serialize
them, so raw link graphs are never retained.
Arbitrary objects are emitted as `[UNSTRUCTURED_OBJECT]`; their keys, accessors,
and custom serializers are never enumerated on the logging path. This keeps
hostile, nested, or accidentally high-cardinality values from turning local
observability into an unbounded synchronous workload.

Each telemetry scope allocates a fresh Effect metric registry. Metric
descriptors must come from a per-registry factory or scoped service because
Effect v4 descriptors cache the hooks resolved from their first registry.
Metric names and attributes are static, and frequency inputs are finite typed
enums with preregistered words rather than user-controlled strings.

The portable root does not reference Node globals. `@maiaos/telemetry/node`
supplies the Node stderr adapter and a serialized, rotating file writer capped
at five 5 MiB files per profile. It enforces mode `0600` on POSIX and uses
no-follow where Node exposes that flag.

Effect v4's core `Logger` is the logging API; Maia does not add a parallel
`PlatformLogger` facade. Platform adapters use Effect `FileSystem` and `Stdio`
services where those contracts retain Maia's security and backpressure
guarantees, with narrowly documented native code for guarantees the generic
API cannot express.

Remote telemetry is deliberately not implemented. See
[the observability contract](../../services/README.md#observability).
