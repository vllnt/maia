# Connection protocol

Source candidate for named vendor-executor accounts (`maia.connection/v1`). The
decision record is [External brain and vendor executors](https://maia-os.vllnt.com/en/docs/maia-swarm/external-executors).

## Operations

| Method                      | Kind     | Exposure    | Receipt |
| --------------------------- | -------- | ----------- | ------- |
| `connection.create`         | mutation | human-only  | yes     |
| `connection.list`           | read     | unsupported | no      |
| `connection.show`           | read     | unsupported | no      |
| `connection.state.set`      | mutation | human-only  | yes     |
| `connection.capacity.set`   | mutation | human-only  | yes     |
| `connection.usage.show`     | read     | unsupported | no      |
| `connection.login.start`    | mutation | human-only  | yes     |
| `connection.login.complete` | mutation | human-only  | yes     |
| `connection.gateway.create` | mutation | human-only  | yes     |
| `connection.models.list`    | read     | unsupported | no      |
| `connection.detect`         | read     | unsupported | no      |
| `connection.system.preview` | preview  | human-only  | no      |
| `connection.system.confirm` | mutation | human-only  | yes     |

Exposure is Agent-definition eligibility, not a grant. Only an authenticated
operator without an Invocation attachment may call these operations.

## Record

- `executor` is `codex-cli`, `claude-code` or `gateway` (below).
- `configRoot` is `{ kind: "maia-managed", path }` or `{ kind: "system-default" }`.
  Callers choose only the kind; Node derives the managed path under its private
  state directory, so a client can never point an account at an arbitrary path.
  A system-default root means the vendor variable is unset and the user's normal
  vendor login is reused.
- Custody stays with the vendor CLI. The record never carries a token, and Node
  never reads the vendor credential file or Keychain entry.
- `endpoint` (optional, system-default vendor accounts only) is
  `{ credential: "cli-config", host }`: the CLI's own config names a custom
  endpoint and a credential helper, and the CLI runs that helper itself. Maia
  keeps the host alone, never the helper command, its output or a key
  (`connection.create` takes it as `endpointHost`; `maia setup` sets it).
- `maxConcurrentSessions` is `1..64` (Node defaults to 2). `connection.capacity.set`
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
  The `flow` follows the executor: a `codex-cli` account takes `browser` or
  `device-code`, a `claude-code` account `pasted-code` alone.
- A `pasted-code` sign-in runs `claude auth login` for the account's own
  config root and returns its `authUrl`. The vendor page shows a one-time
  code after sign-in; `connection.login.complete` takes it as
  `authorizationCode`, a name Node telemetry redacts, with the `loginId` and
  the revision the start returned, hands it to the waiting CLI
  once, and records the sign-in (revision plus one, event
  `connection.login.completed`) only when the CLI then reports the account
  signed in. A clean exit whose status the Node cannot read fails and
  records nothing: the person checks the account. The code is 1 to 4096
  characters without whitespace, single use, and useless without the
  verifier inside that CLI process; no record, result, event, receipt, log
  or request digest carries it. A code without its `#` part is refused
  before it reaches the CLI, and the sign-in keeps waiting. A sign-in
  accepts one code: until it expires, a retry for the same `loginId` gets
  the first code's result, and a code for another connection or after the
  expiry fails, so the person starts again. A newer start for the account
  replaces a waiting one. `authUrl` is always an `https://` link. At a
  terminal, `maia login claude` runs the same vendor sign-in directly.
- A paired client with the operator role, such as the web app, may call
  `connection.create`, `connection.login.start` and
  `connection.login.complete`. None of them returns a secret: the device-code
  sign-in returns only the code and the address the person opens, and the
  pasted code goes in once and never comes back.

## Installed CLIs and setup

- `connection.detect` takes optional `upkeep` and `sessionCli` flags and
  returns both executors, Claude Code first. Without the flags the result
  is the `v1alpha1` shape older strict readers decode; `upkeep: true` adds
  each installed executor's `upkeep` facts (approved build launches, newest
  version, update policy, proposal), and `sessionCli: true` adds the `maia`
  a Session runs: `missing`, or its absolute `path` with `ok`, `broken`
  when `maia --version` fails, or `mismatched` with the Node's own
  `nodeVersion` and, when it prints one, the `version` it prints. Each executor carries: `binary` (`found`, absolute `path`, `onNodePath`, a dotted
  `version`), `auth` (`vendor-login`, `custom-endpoint`, `none` or
  `unknown`), an optional `accountKind` the vendor's status reports (such as
  `claude.ai` or `chatgpt`, never an email), an `endpoint` (`host` and
  `credential`: `helper` or `env-key`) exactly for a custom endpoint, the
  system-default `connection` if one exists, and `executableApproved`. It is
  a read-only coordinator tool (`connection_detect`). The endpoint may include
  a bounded `hint` command for registering a skipped Claude endpoint as a
  gateway; the same endpoint is carried by the setup preview. This optional
  field extends `v1alpha1`: older strict readers reject results that include
  it, so update Node and clients together. Credentials and helper commands
  are never included; unsafe URLs use a `<url>` placeholder. An installed
  Codex also carries an optional `workerPrompt` (`ok`, `failed` or
  `inconclusive`): whether its prompt render still drops the sections the
  worker launch keys remove. It extends `v1alpha1` the same way.
  `includeIntegrations: true` adds `integrations`, the executors setup approves
  but gives no Connection: today `pi` alone, with its `binary` and
  `executableApproved`. pi takes its model from a gateway Connection, so
  the account schema stays the two vendor CLIs.
- `connection.system.preview` takes a `commandId`, an optional
  `maxConcurrentSessions` and an optional `includeIntegrations` flag and returns
  per executor either a skip `reason` or
  the planned `connection` (`create` with name and cap, or `existing` with
  its ID, name and current cap) and `executable` (`approve` or `existing`),
  with a one-minute `proof`, the `inputDigest`, the actor, the expiry and,
  when the request gave one, the same `maxConcurrentSessions`, so a piped
  preview carries every field its confirmation repeats. With
  `includeIntegrations: true` it repeats that flag and returns `integrations`: for `pi` either a
  skip `reason` (`missing`, `not-on-node-path` or `approval-unavailable`)
  or the planned `executable`, and the digest covers it.
- `connection.system.confirm` repeats `commandId`, `maxConcurrentSessions`,
  `includeIntegrations`, `inputDigest` and `proof`. Node claims the proof once, re-detects and
  refuses any change to the previewed steps, then for each executor approves
  the executable with `integration.plan`/`apply` and creates or reads its
  Connection, under command ids derived from the setup command. An approval
  counts only for the binary installed now. The result lists each used
  Connection with the receipts this command caused and, when asked, each
  `integrations` executor it approved or kept, with the `integration.apply`
  receipt of an approval it applied; repeating the confirmed
  proof replays it as `duplicate`, and a proof another confirmation claimed
  fails retryably, so setup previews again.

## Gateway Connections

- `executor: "gateway"` marks an AI gateway (an OpenAI- or Anthropic-compatible
  API with its own accounts and models) that any executor can use. The record
  adds `gateway: { baseUrl }` (and `keyEnv` when the key is by reference, see
  below), always has a Maia-managed root, and never has `limitedUntil` or
  `usage`: the gateway keeps its own quotas.
- `baseUrl` is `https://`, or `http://` to a loopback host (`localhost`,
  `127.x.x.x`, `[::1]`), in canonical form: no credentials, query, fragment,
  dot segments, default port or trailing slash; at most 2048 characters.
- `connection.gateway.create` takes `name`, `baseUrl`, exactly one of `apiKey`
  (one line of 8 to 4096 printable ASCII characters) or `apiKeyEnv`, and an
  optional `maxConcurrentSessions`. The key is a creation input only: no
  record, result, event or receipt carries it, and the request digest
  excludes it. The result's `keyCustody` is `stored` when this call stored its
  key and `kept` when an earlier call already had.
- `apiKeyEnv` is a reference, not a key: the name of the Node's environment
  variable that holds it, `MAIA_GATEWAY_API_KEY` or `MAIA_GATEWAY_API_KEY_`
  followed by upper-case letters and digits (at most 64 characters), so a
  Connection can name no other variable. The Node stores only the name
  (`gateway.keyEnv`, in the record and the request digest), reads the variable
  at each launch and keeps no copy; `keyCustody` is `referenced`.
- `connection.gateway.create` is consequential: Desktop sends it to its own
  machine's Node alone, after its native sheet shows the name and base URL
  and hides `apiKey`.
- A paired operator may create a gateway by its key's variable at a loopback
  base URL alone; see [Use an AI gateway account](https://maia-os.vllnt.com/en/docs/providers/gateway-account#add-the-account-from-the-web-app).
- `connection.models.list` reads the gateway's `/v1/models` now, in OpenAI or
  Anthropic form, and returns at most 512 model ids (`truncated` and `omitted`
  report what it left out). Each model may carry a `displayName` and, where
  its source says so, the `efforts` it takes (each once, each a
  short lowercase word) with the `defaultEffort` among them that it runs
  when a Session names none; Codex's own list fills both, with only the
  levels Maia passes to Codex. A model
  without `efforts` has unknown model-specific restrictions. An empty list
  means Maia offers no explicit level for that model. Run the Node and
  clients on the same release line, since older decoders refuse these fields.
  A model id matches
  `^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}$`. The list leaves out a model the
  provider behind the account refused: one whose last turn on the account,
  by end time, failed with `model_rejected`. A source can list a model the
  provider does not serve (Codex adds its built-in models to the
  provider's). A turn on that model that completes later brings it back; a
  turn that fails another way changes nothing. Since the list no longer
  offers the model, that turn names it by hand: `--model <id>` on
  `maia session create`, or **Other model…** in the web picker. Limits:
  only Codex Sessions report `model_rejected`, so other accounts' lists
  never shrink; Codex reports some setting refusals, such as a model that
  does not take an effort level, only in text that Maia also reads as
  `model_rejected`, which hides the whole model; a Session on the default
  model (no `--model`) hides nothing; and a model the provider does not
  serve shows until one turn on it is refused.
- A Session on a gateway names `connectionId`, the `executor` kind and
  optionally a `model`; `session.executor.model` records it. A vendor account
  refuses a `model` or another executor kind.

## Compatibility

- Names match `^[a-z][a-z0-9-]{0,62}$` and are unique per Node.
- At most one system-default Connection exists per executor.
- Every object rejects excess properties. Results bind the receipt to the exact
  Connection, command, method and aggregate revision.
