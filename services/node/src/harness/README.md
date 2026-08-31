# Harness migration area

`pi-managed/` defines the neutral node service and validates the packaged worker protocol. Its disabled source candidate acquires one exact node-private provider lease, hydrates it under revision/fence checks, delivers it to the worker's in-memory auth store, bounds process lifetime below lease expiry, and releases it after positive process-cleanup proof. Uncertain cleanup preserves the lease until expiry reconciliation. Production launch still adapts imported `pi-rpc` activation code while hard process containment and revision-fenced migration are completed. The remaining `codex/`, `installed/`, and `pi-rpc/` trees are migration-only compatibility code described in [`ARCHITECTURE.md`](../../../../ARCHITECTURE.md).

It is not a public multi-runtime registry. The CLI no longer exposes installed-harness discovery, Codex integration authorization, `pi-rpc`, or runtime selection.

Delete compatibility implementations after the managed Pi worker preserves durable session identity, turn events, interruption, failure recovery, and receipts. Historical database migrations may remain when needed to read existing state.
