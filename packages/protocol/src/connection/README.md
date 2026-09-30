# Connection protocol

Source candidate for named vendor-executor accounts (`maia.connection/v1`). The
decision record is [External brain and vendor executors](../../../../docs/maia-swarm/external-executors.md).

## Operations

| Method                    | Kind     | Exposure    | Receipt |
| ------------------------- | -------- | ----------- | ------- |
| `connection.create`       | mutation | human-only  | yes     |
| `connection.list`         | read     | unsupported | no      |
| `connection.show`         | read     | unsupported | no      |
| `connection.state.set`    | mutation | human-only  | yes     |
| `connection.capacity.set` | mutation | human-only  | yes     |

Exposure is Agent-definition eligibility, not a grant. Only an authenticated
operator without an Invocation attachment may call these operations.

## Record

- `executor` is `codex-cli` or `claude-code`.
- `configRoot` is `{ kind: "maia-managed", path }` or `{ kind: "system-default" }`.
  Callers choose only the kind; Node derives the managed path under its private
  state directory, so a client can never point an account at an arbitrary path.
  A system-default root means the vendor variable is unset and the user's normal
  vendor login is reused.
- Custody stays with the vendor CLI. The record never carries a token, and Node
  never reads the vendor credential file or Keychain entry.
- `maxConcurrentSessions` is `1..16` (Node defaults to 2). `connection.capacity.set`
  changes it at an exact revision; a lower cap does not stop running Sessions,
  it only refuses new admissions until enough of them end.
- `limitedUntil` is a vendor-reported availability window, separate from login
  validity; it is `null` until an executor records a limit.
- `revision` starts at `1` and advances by one per state change. Records are
  disabled, never deleted.

## Compatibility

- Names match `^[a-z][a-z0-9-]{0,62}$` and are unique per Node.
- At most one system-default Connection exists per executor.
- Every object rejects excess properties. Results bind the receipt to the exact
  Connection, command, method and aggregate revision.
