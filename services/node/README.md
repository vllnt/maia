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

The Node also implements the release-disabled `voice.pi.relay.preview`,
`voice.pi.relay`, and `voice.pi.relay.reconcile` authority. Preview resolves the
sole eligible public Maia Pi Session and snapshots its private runtime Session
and activation command generation with exact Workspace/context revisions. Schema
v27 persists only a digest of the short-lived one-time proof. Relay binds the
local actor, method, body intent digest, command, Workspace/context revisions,
public Session, and expiry, then consumes the proof atomically with preparation;
an exact relay replay bypasses a second consume. Reconcile exposes only
`previewed`, `expired`, `prepared`, `dispatching`, `acknowledged`, or
`outcome-unknown` plus public authority fields. Delivery acknowledgement,
duplicate receipts, and uncertain outcomes remain durable, while raw body,
proof material, and private runtime identities stay out of public results.
Production composition intentionally omits the external Pi adapter and therefore
fails closed until that boundary is explicitly reviewed and wired.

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
