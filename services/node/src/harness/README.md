# Harness boundaries

`pi-rpc/` is the Darwin Session driver: Node owns the Session and pilots official Pi `--mode rpc` under `cooperative_pi_rpc_conversation`. That path does not claim hard containment and does not modify the Pi CLI. `pi-managed/` remains the hard-containment worker (Windows Job Object). It validates the packaged worker protocol, acquires one exact node-private provider lease, hydrates it under revision/fence checks, bounds process lifetime below lease expiry, and releases it after positive process-cleanup proof. Uncertain cleanup preserves the lease until expiry reconciliation.

`codex/` retains only the independently registered Codex runtime probe. `pi-rpc/` also retains the no-model probe and its integration-authorization/process-authority dependencies. `installed/` provides the filesystem-only inventory and exact executable resolution needed by those operations. Codex/installed probes do not create, activate, or mutate Sessions, and the CLI does not advertise them.

Historical database migrations and compatibility decoders remain so preserved runtime identities, events, receipts, and rows stay readable and fail closed for current mutation.
