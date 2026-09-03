# `@maiaos/node`

The Maia node is the local durable authority. It owns SQLite state, local IPC, operation validation, event order, receipts, projections, process ownership, and restart reconciliation.

This README records implemented and source-candidate behavior. The normative
target is split between the
[Node architecture](../../docs/maia-node/architecture.md), the
[shared contracts](../../docs/reference/contracts.md), and the
[operations, recovery, and observability contract](../../docs/operations.md).

The target Node is the single streaming server for every authorized Agent,
Swarm, Node, provider, voice, A2A, security, and storage observation. Workers do
not serve clients. Authoritative events are replayed from the transaction/outbox
path; bounded diagnostic batches are coalesced with explicit gap evidence.
Shared logical partitions, processor checkpoints, and broker fan-out let one
aggregate subscription follow many Projects and Sessions without increasing
worker emissions.

The server binds to loopback by default. Reachability does not replace Maia authentication or authorization.

The authenticated local protocol implements the release-disabled
`workspace.membership.attach`, `workspace.select`, and
`workspace.context.show` client candidates. SQLite owns bounded cross-project
membership, one durable active Workspace context, exact project/repository
ownership, independent context and Workspace revision fences, canonical prompt
input projections, events, and replayable receipts. Attach and select commit
membership or focus, both revisions, the active pointer, event, and receipt in
one transaction; cached clients cannot overwrite this authority.

The Node also implements the release-disabled `voice.pi.relay` authority. It
validates the exact active Workspace, context revision, Workspace revision, and
running `pi-rpc` Session before durably preparing and claiming one bounded
message. Schema v26 snapshots the private Pi runtime Session identity separately
from the public Maia Session receipt target, so external dispatch cannot confuse
the two identity domains. Delivery acknowledgement, duplicate receipts, and uncertain outcomes
are persisted; success receipts are created only with acknowledgement. Restart
recovery keeps provably pre-I/O preparations retryable and fences dispatching
records as `outcome-unknown`. The authenticated HTTP adapter accepts only
loopback targets, credential bindings for the exact Workspace and Session,
matching idempotency
headers, bounded responses, and positive Pi receipts. Production composition
intentionally omits this adapter and therefore fails closed until the reviewed
Pi extension is explicitly installed and the release boundary is qualified.

## Provider pools

The node implements the public `provider.pool.list` read from private, strict JSON pool files in `~/.maia/provider-pools/`. It prepares owner-only directories, rejects symbolic links, hard-linked or non-`0600` files, validates bounded OAuth records, and returns credential-free summaries with active, unexpired private leases subtracted.

A node-private SQLite authority now selects an exact structurally safe credential deterministically and records only bounded lease metadata. Acquisition is transactional, exclusive, fixed-TTL, and operation-idempotent; private hydration and release require the exact revision and fence, and release is idempotent. A global private operation ledger binds acquire/release replay to internally computed canonical request digests. Startup and pre-selection reconcile expiry, while private hydration resolves only the exact current safe credential. The disabled managed-Pi source candidate now binds one lease to one exact session, supplies its credential through bounded initialization into the worker's in-memory auth store, imposes a lease-bounded process lifetime, and releases after positive process-cleanup proof. Cleanup failure or uncertainty preserves the lease until expiry reconciliation. There is no public protocol, SDK, or CLI lease operation, no renewal, and no production worker delivery or managed-Pi activation. Renewal and production binding remain future work.

## Agent boundary

The source candidate for the future production `pi` boundary is an out-of-process official-Pi managed worker with a curated environment and explicit private Maia-owned state. Its private tests now exercise bounded credential leasing and in-memory delivery, but it remains disabled because the current native process host cannot provide the hard containment required for model-authored tools and no revision-fenced profile migration exists. Existing durable `pi-rpc` session identities continue through the compatibility adapter.

Imported Codex, installed-harness, and `piRpc` remain migration areas. They are not advertised by CLI help. See [`ROADMAP.md`](../../ROADMAP.md).

## Development

```sh
pnpm --filter @maiaos/node build
pnpm --filter @maiaos/node lint
pnpm --filter @maiaos/node typecheck
pnpm --filter @maiaos/node test
```

Tests use deterministic clocks, identifiers, transports, and resource layers where practical. Production behavior is claimed only when observed at its real boundary.
