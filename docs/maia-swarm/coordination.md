# Swarm coordination: primitives and Skills

Status: **Planned** (S5, S15–S22 in the
[roadmap](../../ROADMAP.md#swarm-coordination-slices); the S16 `port` kind is
in progress). Source candidates today: the `maia-orchestration` Skill and
`run create`.

Maia supplies deterministic primitives; Skills carry the coordination
([decision](../decisions.md#d-026)). The verb set is small:
create an isolated unit, start a Session, send, read status, wait for a state,
read the transcript by cursor, cancel. Maia exposes those verbs and the shared
resource primitives below through the protocol registry, so the CLI, SDK and
MCP agree. Agents coordinate only through the Node, the hub every agent and
harness shares ([decision](../decisions.md#d-001)).

## Shared resources: one lease table

Agents on one machine collide on ports, databases, devices and merges. One
advisory lease table covers them:

```text
{ leaseId, kind: port | lock, key, ownerSession, name?, reason?,
  grantedAt, expiresAt, nodeEpoch }
```

- **`port`**: the Node allocates. It first tries a stable preferred port derived
  from the Project, worktree and name (stable URLs), then scans its range, skips
  ports browsers block, and grants a port only when a TCP connect to 127.0.0.1
  and `::1` is refused, a bind on 127.0.0.1 succeeds, and (where available) the
  listening-socket table does not list it. A bind probe alone reports busy
  ports as free on macOS, because Node.js sets `SO_REUSEADDR`.
- **`lock`**: an exact string key, no globs. Conventions: `db:<name>:migrate`,
  `device:<udid>`, `task:<id>`, `git:merge:<repo>`, `file:<path>`.
- **Advisory, never enforcing.** Acquire returns a grant or
  `held { holderSession, reason, expiresAt }`. Maia does not restrict binds in
  the kernel, kill processes by port or name, reserve files by glob, add
  pre-commit guards, or make leases a launch prerequisite
  ([decision](../decisions.md#d-027)).
- **Every lease ends on its own**: with its owner Session's cleanup proof, at
  TTL expiry without renewal (locks 10 minutes by default, ports 4 hours), and
  when the Node epoch changes at restart. Only the owner renews or releases.
- Databases, devices, Redis and Docker Compose use `MAIA_WORKSPACE_SLUG` and
  `lock`, not dedicated primitives; build tools keep their own locks; stable
  ports give stable URLs without a `.localhost` reverse proxy
  ([decision](../decisions.md#d-027)).

```text
maia port lease [--name web] [--count 1..10] [--prefer <port>] [--ttl 4h]
maia lock acquire <key> [--ttl 10m] [--reason <text>] [--wait 60s]
maia lease renew <lease-id> [--ttl <duration>]
maia lease release <lease-id>
maia lease list [--kind port|lock] [--mine | --session <id>]
maia port list [--port <n>] [--unleased]
```

`maia port list` joins listening sockets with leases and process trees: port,
interface, process, command, Session, and how it was attributed (lease, tree,
working directory or none).

At launch, a Session receives `MAIA_SESSION_ID`, `MAIA_WORKSPACE_SLUG` (lower
case, digits, `-` and `_`, valid as a Docker Compose project name) and, when it
holds port leases, `MAIA_PORTS` and `MAIA_PORT`. Maia never overrides `PORT` or
any harness variable; project scripts decide how to use these.

## Orchestrator memory: the Run ledger

The `run.*` family (create from a task graph, tasks, inbox, questions,
dispatches) becomes the orchestrator's durable memory over executor Sessions,
so a coordinator that loses context or restarts rebuilds its state by reading
it ([decision](../decisions.md#d-028)): `run create --graph-stdin`
(exists), then `run task list --ready` and
`run task settle --outcome succeeded|failed --session <id> --evidence-stdin`
(S19). A dispatch is one authoritative attempt at a task (one Session); a task
that fails three dispatches stops being ready until a person or the
orchestrator reopens it. Maia adds no second task or claim engine, planner or
scheduler.

`session observe` gains an `attention` value per Session
(`approval_pending`, `question`, `failed`, `stalled`, `settled_unreviewed`),
so an orchestrator wakes only when there is something to do.

## Isolation and review

Each coding Session works in its own worktree from a base ref. Creation runs
the Project's setup command and copies the git-ignored files the Project lists
(such as `.env`). `session diff [--stat]` shows the change against the base;
`session archive` stops the Session, removes the worktree with a cleanup proof
and keeps the branch; archived worktrees are pruned after a delay. Integration
(rebase, test, merge or pull request) always needs a person's confirmation.

## Safety

Maia must never become an unauthenticated side channel between agents, such as
a shared message board reached with one shared credential
([decision](../decisions.md#d-030)).

- **One authenticated channel.** Agents coordinate only through the Node.
  Every message carries a Node-stamped sender; peer content is data, never
  authority or consent.
- **No shared credentials, and workers cannot read the operator's.** Each
  worker gets a Session-bound credential; on Linux, Landlock denies workers
  reads of the Node runtime directory and the auth file (S18a). Without this,
  roles mean nothing. Maia adds no secret broker
  ([decision](../decisions.md#d-031)).
- **Bounded fan-out.** Session depth (1 by default), live children per parent,
  messages per sender per minute and leases per Session are Node-enforced
  (S18b). Messages are parent-mediated; there is no broadcast board, LLM
  voting or consensus.
- **Liveness belongs to the Node.** No worker heartbeats and no typing into
  terminals; agents use structured protocols.
- **Fast, exact stops.** An emergency hold on one exact Project, Connection,
  Node or capability rejects new work at once and fences running work at the
  next safe edge (S20; design in
  [operations](../operations.md#capability-enablement-and-kill-switches));
  there is no `all` target ([decision](../decisions.md#d-029)).
- **Audit.** Every mutation has a receipt and an event with a timestamp;
  leases and holds are events too.

## Skills

Few, cohesive Skills: a short kernel plus references the `maia` binary serves
for its own version (progressive disclosure, so a Skill never drifts from the
CLI it describes).

Orchestrator Skills (the user's plugin):

| Skill                         | Encodes                                                                                                                                                                                                                                                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maia-orchestration` (exists) | The loop: discover, spawn, send, join, observe, intervene, receipts. An empty wait is a checkpoint; silence never authorizes stop, retry or release.                                                                                                                                                 |
| `maia-swarm-plan`             | Effort scaling (one Session by default; 2–4 for comparisons or independent slices; 3–5 to start for wide work); budget check first; task brief (target, change, constraints, owned files, observable acceptance); real dependencies only; record the graph in the Run.                               |
| `maia-swarm-supervise`        | Launch the whole independent wave, then wait; validate each report against its task; retry only a positive failure in a new Session, escalate to a person after two; stall ladder (observe, events, interrupt, provider8 once); progress at milestones; every settled Session reused, kept or archived. |
| `maia-swarm-review`           | Diff stat, then the diff; run the acceptance tests; an independent read-only reviewer Session; at most two fix rounds; integrate one Session at a time with rebase and tests; merge only after a person confirms.                                                                                    |

Worker Skills (injected into worker Sessions only):

| Skill                | Encodes                                                                                                                                                                                                                                                                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `maia-worker`        | Do the assigned task in the owned files; never start Sessions; ask the parent instead of the local question UI; read the inbox before new files, after tests and before the report; use `maia port lease` and `maia lock`; report contract: outcome, three-sentence summary, files changed, tests run, risks, long output by file reference. |
| `maia-worker-review` | Check against the task and acceptance; findings with severity and file:line; no edits.                                                                                                                                                                                                                                                       |

Authoring rules: the description is the trigger (third person, what and when,
at most 1,024 characters); `SKILL.md` under 500 lines; references one level
deep; exact commands for fragile sequences; at least three evaluation
scenarios written before the Skill; no Skill changes under running agents.
Coordination rules that matter for safety are enforced by the Node, not by
Skill text: agents ignore rules written only in prompts.
