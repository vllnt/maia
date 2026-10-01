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
| `connection.usage.show`   | read     | unsupported | no      |
| `connection.login.start`  | mutation | human-only  | yes     |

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

## Usage and sign-in

- `usage` is the last snapshot Maia read for the account: bounded `windows`
  (`session`, `weekly` or `other`, `usedPercent` 0–100, optional `resetsAt` and
  `windowMinutes`), optional vendor `resetCredits`, optional `account`
  (`email`, `plan`) and, instead of windows, `unavailable` with a reason.
  `connection.usage.show` returns the record with its snapshot and, with
  `refresh: true`, reads the vendor first. Windows are vendor reports, not a
  Maia grant; Node admission still uses `state`, `limitedUntil` and the cap.
- `connection.login.start` begins the vendor's own sign-in for a Maia-managed
  root and returns what the operator must open or type (`authUrl`, or
  `userCode` plus `verificationUrl`) with a `loginId` and `expiresAt`. The
  vendor completes the login inside its root; Maia never sees the credential.
  Today only `codex-cli` supports it. A Claude Code account signs in with
  `claude auth login` run for its own config root, which keeps one Keychain
  login per root; Maia never stores or reads a vendor credential.

## Compatibility

- Names match `^[a-z][a-z0-9-]{0,62}$` and are unique per Node.
- At most one system-default Connection exists per executor.
- Every object rejects excess properties. Results bind the receipt to the exact
  Connection, command, method and aggregate revision.
