# External brain and vendor executors (v1)

Status: accepted decisions and spike evidence, recorded 29 September 2026.
Implementation status per slice is tracked in the [roadmap](../../ROADMAP.md#v1-external-brain-and-vendor-executors);
this document is not a claim that any slice is released.

## Outcome

An external brain — Claude Code or Codex CLI, running on the user's own
subscription — drives Maia through the public `maia` CLI and a shipped Skill.
Maia Node is the headless backend: it owns Sessions, turns, events, receipts,
account binding, concurrency and recovery, and runs vendor executor workers in
Maia-created Git worktrees.

```text
Claude Code / Codex CLI (brain) ── maia-orchestration Skill ──> maia CLI ──> Maia Node
                                                                             │ sessions, turns, events,
                                                                             │ receipts, slots, pools
                     ┌───────────────────────────────────────────────────────┴──────┐
       codex app-server (CODEX_HOME=<account root>)        claude via Agent SDK (CLAUDE_CONFIG_DIR=<account root>)
       permission profile: workspace-only                  PreToolUse hook: worktree-only reads
```

## Decisions

| ID  | Decision                                                                                                                                                                                                  | Consequence                                                                                                                                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | v1 workers are vendor executors: Codex CLI through `codex app-server`, and Claude Code through the Agent SDK driving the user's installed `claude` binary.                                                | Amends the roadmap boundary "Maia Agent is the approved worker backend" for v1. Native Maia Agent (Pi) tool workers remain later work.      |
| D2  | Containment is the vendor sandbox configured by Maia, qualified by the spike below. Codex runs with a Maia permission profile passed as `-c` overrides; Claude runs with a fixed PreToolUse path policy.  | Read-only first. Coding workers (write profile, Claude Bash sandbox) are a separate qualified slice.                                        |
| D3  | Accounts are grouped by a `connectionPool` bound to a Workspace (container) or Project, in `single` or `rotate` mode.                                                                                     | Rotation is explicit, recorded, opt-in, and happens only when a Session is admitted.                                                        |
| D4  | Claude uses `@anthropic-ai/claude-agent-sdk` the way Tool3 does: `pathToClaudeCodeExecutable`, Node-owned `spawnClaudeCodeProcess`, `settingSources: []`, `strictMcpConfig`, never `bypassPermissions`. | Adds one dependency. Its license is Anthropic's commercial terms (package README), not an open-source license; the exact version is pinned. |

The user accepts the terms risk of subscription use per Connection. Anthropic
permits subscription use through the unmodified `claude` binary signed in by
the user; Maia never stores, reads or proxies Claude.ai or ChatGPT credentials.

## Spike evidence

Environment: darwin-arm64, `codex-cli 0.153.4`, Claude Code `2.1.284`, Agent SDK
`0.3.284`. Decoy files lived under the user's home, outside `/tmp`.

| Check                                                                                                             | Observed                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `codex app-server` `initialize`, `account/read`, `account/rateLimits/read`, `thread/start`, `turn/start`          | All succeeded over stdio JSON lines.                                                                                                                                                                                                              |
| Codex usage limit                                                                                                 | Typed `error` notification with `codexErrorInfo: "usageLimitExceeded"` and a reset time; `account/rateLimits/read` returns `usedPercent`, `resetsAt`, `rateLimitReachedType`.                                                                     |
| Codex built-in `:read-only` profile                                                                               | Writes and network denied, but reads allowed everywhere, including other repositories, a sibling account root and `~/.codex/auth.json`. Not sufficient isolation.                                                                                 |
| Codex custom profile (`":root" = "deny"`, `":minimal" = "read"`, workspace root `read` or `write`, via `-c` only) | Worktree readable (and writable for the write profile); other folders, sibling account root and `~/.codex/auth.json` unreadable; writes outside denied; network denied. `/tmp` stays reachable, so each Session gets its own temporary directory. |
| Agent SDK `query()` with the installed `claude` and the default login                                             | Turn completed on the plan: rate-limit event `status: allowed`, `isUsingOverage: false`; no 401 and no extra-usage rejection.                                                                                                                     |
| `spawnClaudeCodeProcess`                                                                                          | Called with the executable, arguments and environment, so Node's process manager can own the child.                                                                                                                                               |
| Claude built-in Read                                                                                              | Reads inside the working directory are auto-allowed; reads outside are routed to `canUseTool`, where Maia denies them by path. Bash was denied by policy.                                                                                         |
| Explicit `CLAUDE_CONFIG_DIR=~/.claude`                                                                            | Reported "Not logged in": the Keychain entry is keyed by the variable. The user's default login is therefore modelled as the variable being unset.                                                                                                |

Not yet observed: concurrent Codex processes on one account root across a token
refresh (needs a second live account), and model-driven commands under the
custom Codex profile inside an app-server thread (the default Codex account was
at its weekly limit during the spike).

## Claude Code executor

Claude Code Sessions run the Agent SDK inside the Node as a protocol client,
the way Tool3 does, while the `claude` process itself belongs to Maia's
process manager:

- `query()` runs in streaming-input mode, one long-lived Claude session per
  Maia Session; the Maia Session keeps the Claude session id (a UUID Maia
  chooses) so a restarted Node resumes it with `resume`.
- The SDK asks for its process through `spawnClaudeCodeProcess`. Maia returns
  a bridge at once, checks the requested executable, working directory and
  flags (no `--dangerously-skip-permissions`, `--mcp-config`, `--plugin-dir`
  or `--add-dir`), then launches the approved binary with owner kind
  `claude-code-session` in the cooperative multi-process-group tier Codex
  uses. CPU, memory, process count and cleanup are therefore the manager's.
- Traced with SDK 0.3.285 and Maia's options: the SDK starts no other process
  (no `security` Keychain read, no `plutil`) and never touches credentials.
  Maia never passes `sessionStore`, the one option whose code path copies the
  OAuth token.
- Claude receives a fixed environment: `HOME`, `LANG`, `LC_ALL`, `PATH`,
  `USER`, a private `TMPDIR`, `CLAUDE_CONFIG_DIR` for a Maia-managed account,
  `DISABLE_AUTOUPDATER=1`, and the SDK's own markers. An ambient
  `ANTHROPIC_API_KEY` never reaches it, so every turn uses the account's
  subscription login; a Connection without one fails with
  `authentication_failed`.
- Read-only policy: `settingSources: []` (no user or project settings or
  hooks), `strictMcpConfig` with no MCP servers, tools limited to Read, Grep
  and Glob, `permissionMode: "dontAsk"`, and a PreToolUse hook that denies any
  path whose real location leaves the worktree (absolute or `..` globs,
  symlinks out). Unlike `canUseTool`, the hook also sees auto-allowed reads.
  Live check: a read of a decoy outside the repository was denied and its
  content did not leak.
- A person approves Claude with `maia integration claude-code plan|apply`.
  The official installer hard-links the current version into
  `ClaudeCode.app`, and Maia's vouch policy refuses a user-owned binary with
  more than one link. `plan` therefore copies the resolved binary into a
  Maia-owned, content-addressed file, and Sessions launch that copy, which
  also pins the approved version against Claude's auto-updates.
- A rejected subscription window (`rate_limit_event` with `status:
rejected`) marks the account `limitedUntil` its reset and fails the turn as
  `failed/runtime_failed`, like a Codex usage limit.

## Coordinator plugin

The `maia` Claude Code plugin (`plugins/maia`, listed by the repository's
`.claude-plugin/marketplace.json`) ships the `maia-orchestration` Skill. It
teaches a coordinator the CLI loop: discover Projects, Workspaces and
Connections, create and start Sessions, send turns, join them with `turn wait`,
watch `session observe`, and interrupt, stop or resume. Its
`registry-lock.json` claims only registered commands and is checked by the
HPS0 bundle contract. Load it with `claude --plugin-dir plugins/maia`, or add
the repository as a marketplace and install `maia@maiaos`. The Skill never
runs integration or login commands; a person approves executables and signs
accounts in.

Live check: a headless Claude Code with only this plugin and `maia` commands
allowed spawned a second Claude Code worker, sent one task to each of two
workers, joined both with one `turn wait` and reported both answers.

**MCP (S4c).** The plugin's `.mcp.json` starts `maia mcp`: an MCP server over
stdio whose twenty tools are generated from the protocol's coordinator tool
registry (`packages/protocol/src/coordinator-tool`). Each tool is one Node
operation with the wire parameters as JSON arguments, so the brain needs no
shell quoting or stdin; the CLI stays the fallback and the human surface. The
server uses the operator's local credential and profile, exposes no human-only
operation, and reports failures as tool errors carrying the protocol error and
any command id to reconcile. Over SSH (`ssh host maia mcp`) the same server
reaches another host's Node without a new listener.

Live check (30 September 2026): a headless Claude Code with only the MCP tools
allowed discovered the Project, Workspace and Connection, created and started
two Claude Code workers, sent each a question, joined both with `turn_wait`,
read both answers with `turn_show` and stopped both: 15 tool calls, no errors,
48 seconds. A first attempt hit `saturated` on `session_start` because two
stale Sessions held the account's slots; the brain reported it and proposed
stopping them rather than guessing.

## Stop, resume and wait

A brain drives each Session with three primitives besides `turn send`:

- `session stop` records the stop, fails queued turns as `turn_rejected`,
  settles an in-flight turn `outcome-unknown`, then ends the process tree.
  The activation keeps the vendor thread (Codex thread id, Claude session
  id).
- `session resume` reopens a stopped or failed Session on that thread, so the
  conversation keeps its context; a Session stopped before its first launch
  starts fresh. Account slots and limit windows apply as for `session start`,
  and a resume waits for the previous runtime to end (or fails retryably)
  so two runtimes never share one Session.
- `turn wait` blocks on 1..16 turns (all, or `--any`) in bounded 4-second
  Node waits, so a brain can fan out turns and join them without polling
  `turn show`.

## Accounts (Connections)

A Connection is a named account: `adapter` (`codex-cli` or `claude-code`),
`configRoot`, state, slot cap and grants. Custody stays with the vendor CLI.

- **Maia-managed root:** `<maia home>/accounts/<connection-id>`. The user signs in
  through the vendor flow with the variable set explicitly
  (`CODEX_HOME=<root> codex login`, `CLAUDE_CONFIG_DIR=<root> claude auth login`),
  which `maia login <adapter> --name <name>` runs.
- **System default:** the variable is unset, reusing the user's normal login.
- Maia never opens `auth.json`, `.credentials.json` or the Keychain. Every
  launch sets or unsets the variable explicitly and never inherits it from the
  Node process.
- Maia's own `auth.json` must not hold an Anthropic subscription login; the
  provider pool projection excludes it.

## Connection pools

- A `connectionPool` belongs to exactly one Workspace or Project. Its members
  must be Connections granted to that scope. A Project pool overrides its
  Workspace pool.
- Resolution: explicit `--connection` or an Agent definition pins one account and
  bypasses rotation; otherwise the Project pool, then the Workspace pool;
  otherwise the request fails closed. No default crosses Workspaces.
- `single` always uses its one member. `rotate` picks, at Session admission,
  the enabled member with free slots that is not `limited`, preferring the fewest
  active Sessions, then the lowest Connection ID.
- Every turn after the first stays on the Session's Connection, because the
  vendor thread lives in that account's root.
- `limited` (with `resetsAt`) is an availability state separate from login
  state. It is set only from vendor-reported signals: Codex `usageLimitExceeded`
  and rate-limit notifications, Claude `rate_limit_event`. No private usage
  endpoint is polled.
- A Session that hits a limit ends `blocked` with `usage_limit` and `resetsAt`.
  The brain may dispatch the task again as a new Session only after the blocked
  one has settled, and the new Session records which one it supersedes.
- Every selection and skip is an event with pool, Connection and reason.

## Containment policy

| Phase                     | Codex                                                                                              | Claude                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Read-only (current)       | Profile `maia-read`: root deny, minimal read, worktree read, network off; `approvalPolicy: never`. | PreToolUse hook: Read/Grep/Glob only inside the worktree; Bash, writes, web and MCP denied; no interactive approval. |
| Coding (later, qualified) | Profile `maia-write`: worktree write, same denials.                                                | Bash only through Claude's sandbox after the same decoy qualification; writes inside the worktree.                   |

Codex also inherits the account's `config.toml`. Dogfooding showed that
`-c mcp_servers={}` merges into the user's MCP table instead of replacing
it: every configured server (for example a JavaScript REPL, a deployment
tool, computer use) started inside the read-only worker as a child of
app-server, outside the permission profile. Maia therefore:

- lists the configured MCP server names with a short-lived app-server that
  starts no thread (listing starts no server), then launches the Session with
  `-c mcp_servers.<name>.enabled=false` for each;
- disables the vendor features that run outside the profile, reach the
  network or read other projects' memory (`apps`, `browser_use`,
  `browser_use_external`, `computer_use`, `hooks`, `image_generation`,
  `in_app_browser`, `memories`, `multi_agent`, `plugins`, `remote_plugin`,
  `skill_mcp_dependency_install`, `tool_suggest`) and sets
  `web_search="disabled"`, because hosted search bypasses the local network
  denial;
- ends the Session when app-server still reports an MCP server starting, so
  a server from a project config layer cannot survive silently.

Interactive approvals reach a human only after the external-coordinator
principal exists, so a brain cannot approve its own worker's request.

## Remote bootstrap and discovery

**Remote bootstrap (S10).** The operator grants SSH access once; everything else
is a `maia` operation an agent can run: probe the host (OS, architecture, cgroup
v2, service manager, disk, installed harnesses), install a pinned private Node
runtime and the Maia build beside anything already installed, build or place the
Linux process host, register a user service, then enroll the Node. Each step is
idempotent, reports what it changed, and stops at the first missing
prerequisite (for example a privilege it cannot obtain). SSH carries only the
bootstrap and, until enrollment exists, the MCP; it is not a control protocol.

**Discovery and adoption (S11).** Claude Code keeps one transcript per session
under `<config root>/projects/<encoded directory>/<session id>.jsonl`; Codex keeps
dated rollouts under `<CODEX_HOME>/sessions`. Discovery reads metadata only
(session id, working directory, Git root and branch, last activity, whether a
process still runs there), never message content, and lists repositories to
propose as Projects. Adoption is explicit and applies to an ended session: Maia
creates a Session on the matching Connection and resumes that session id, so the
conversation keeps its context under Maia's policy (read-only today). A session
still running outside Maia is shown as external and read-only; Maia never
signals or takes over a process it did not launch.

## Multi-host dogfood (Master VPS)

Target: a Control Node on the Mac and workers on the Master VPS, driven from
Claude Code and the desktop app, with local and remote agents side by side.
Inspected read-only on 30 September 2026 over the tailnet (`vps-master`):

- Ubuntu 25.10, x86_64, 12 cores, 45 GiB memory (about 8 GiB available),
  108 GB free disk; load average about 95, from long-running Pi sessions,
  builds, a headless browser and containers. New workers compete with them.
- Claude Code 2.1.285 and Pi 0.87.1 in `~/.local/bin`; Node v26.7.0 in the
  login shell (Maia pins 24.19.0); Codex CLI absent.
- The Linux process host (`services/node/native/process-host/linux.c`, source
  candidate, not release-qualified) runs every tree under hard containment:
  one cgroup v2 directory per tree, a sibling of the Node's own cgroup inside
  the delegated subtree. The kernel enforces the memory limit and caps the tree at 64 tasks per allowed process, at most 8,192 (threads included); the helper counts
  processes, as macOS does, and enforces that count, CPU and wall time.
  `cgroup.kill` stops the tree, and an empty, removed cgroup is the
  `linux_cgroup_empty` cleanup proof. A
  separate reaper process removes the tree if the helper dies. The Node must
  run in a systemd user unit with `Delegate=yes` and `DelegateSubgroup=node`;
  outside such a unit the helper fails closed with
  `cgroup_delegation_unavailable`.
- The cgroup files belong to the user that runs the worker, so the helper
  confines each target before it runs:
  - `no_new_privs` and a Landlock domain that denies writes anywhere under
    `/sys` (its limits, `cgroup.procs`, sibling cgroups), signals and abstract
    unix sockets outside the tree; a host with cgroupfs mounted outside
    `/sys` gets no launch (`cgroupfs_outside_sys`);
  - a seccomp filter for what Landlock does not mediate: `clone3` answers
    `ENOSYS` (with `CLONE_INTO_CGROUP` it would start a child in another
    cgroup; libc falls back to `clone`), and `prlimit64`, `sched_setattr`,
    `sched_setscheduler`, `sched_setparam`, `setpriority` and `ioprio_set`
    work on the caller only, so a target cannot kill or starve its helper,
    the reaper or the Node;
  - the helper is not dumpable (no reading its pipes or memory through
    `/proc`) and holds `cgroup.kill` and `cgroup.events` open from prepare, so
    a `chmod` cannot take away its kill switch or the reaper's;
  - once a second it checks that the limits and the leader's cgroup are
    unchanged and fails the run as `containment_lost` otherwise; a target
    file changed between prepare and start is refused, and a failed exec is
    reported as `target_exec_failed`, not as an exit.

  This needs Landlock signal scoping (Linux 6.12 or later); on an older kernel
  the helper refuses every launch with `landlock_unavailable`.

- **Known limit: this bounds the tree, not the user.** Limits and cleanup hold
  for every process in the tree. A hostile worker running as the same user is
  not isolated from that user's files, credentials, sockets or services: it
  can read whatever the user can (including `~/.maia`, `~/.ssh` and the Node
  API token), write outside `/sys` (shell startup files, systemd user units,
  Git hooks, other executables that run later), and ask a user service
  (`systemd-run --user` over the session bus) to start a program outside the
  tree. The cleanup proof covers tree membership only. Workers on one Node are
  not isolated from each other either: one can pin another's CPUs or raise the
  Node's OOM score. A worker that removes the modes of sibling trees or the
  shared parent no longer stops them: helpers hold their cgroup descriptors
  and restore the delegated modes before each launch and removal. Closing this needs a
  per-executor filesystem allowlist and, for full isolation, a separate
  worker account; neither is in v1.
- On the VPS (Linux 6.17, 1 October 2026) a Node built there reported
  `hard_containment; hard limits enforced` and attached a Git project through
  the helper. `testing/run-linux-host-checks.sh` passes all 17 lifecycle scenarios on the release and AddressSanitizer builds. The hostile `breakout` target tries
  to raise its limits, create a sibling cgroup, move itself out, `clone3`
  into another cgroup, signal its helper, `prlimit` its helper, open the
  helper's pipes, reach an outside abstract socket and `chmod` its kill
  switch; all are refused and termination still proves cleanup. Before the
  review fixes the same target reached mask 448 (`clone3`, `prlimit` and the
  abstract socket succeeded). Other scenarios cover a target that closes its
  input (the helper once spun at 97% CPU), one process with 40 threads under
  a two-process limit, and a script whose interpreter is missing.

Order: Linux process host → an independent VPS Node that the Mac brain drives
through `maia mcp` over SSH (no new network listener; the VPS Node stays on
loopback) → MN0–MN3 enrollment and placement so the Mac Control Node and the
desktop app see local and VPS workers in one view. Installing on the VPS,
logging accounts in and running workers there each need the operator's go-ahead;
nothing restarts or stops the existing workloads.

## Delivery order

`S0 baseline → SP spike → D2 → S2a one Connection → S3 Codex executor (read-only)
→ S4a headless fan-out and Skill → S6 Claude executor → S1 external-coordinator
principal → S4b question/answer loop and live approvals → S2 accounts and pools
→ S5 coding workers → S7 dozens of Sessions`. Multi-node placement remains
MN0–MN5.
