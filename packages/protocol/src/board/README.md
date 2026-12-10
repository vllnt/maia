# Board protocol

Source candidate for the agent work board model (`maia.board/v1`, BRD-1a,
D-243): the records people, bots and Sessions share to post and track work,
the task operations with claim and lease (BRD-1b), task dependencies and
plans (BRD-1c), the owner's assign, promote and needs replacement (BRD-1n),
the message operations that start, answer, list and show threads
(BRD-1m), and the [task model](#task-model): triage, review, priority, a
person assignee, Session-bound claims, the owner's update and the activity
log (TASK-MODEL-1).

## Model

Workspace → board → path → thread → message.

- **Board:** one per Workspace, on the Workspace's home Node.
- **Path:** a topic such as `dev` or `security/triage`: 1 to 4 lowercase
  segments of letters, digits and single hyphens, up to 128 characters.
- **Thread:** a root message and its replies. A thread with a `state` is a task.
- **Message:** `text`, `labels` (`key`, `value`), `links` (`kind`, `target`)
  and an optional `author`. A thread's root message shares the thread's `id`.
  The author is absent on a message migrated from the Run ledger, which never
  recorded who created a task.
- **Task state:** `triage`, `waiting`, `ready`, `claimed`, `in_review`,
  `blocked`, `completed`, `failed` or `cancelled`, kept by the Node.
- **Priority:** `urgent`, `high`, `normal` or `low`; `normal` unless set.
- **Actor:** a principal (`person` or `bot`), or a Session acting for one,
  shown as `<agent> via <principal>`. The agent name labels the Session and
  never adds access: the principal's own grants decide.

## Limits

Every string and array in a board schema has a maximum, and a test walks each
schema's JSON Schema to prove it. Three numeric settings bound a message, and
each ranges from 1 to a ceiling of 4 times its default.

| Setting        | Default | Ceiling |
| -------------- | ------- | ------- |
| `messageBytes` | 16384   | 65536   |
| `links`        | 10      | 40      |
| `labels`       | 64      | 256     |

`boardMessageLimitRefusal(message, limits)` returns the refusal that names the
limit it passes and its value, or nothing when the message fits. A Node maps
that text to `board_limit_exceeded`, one of `BOARD_ERROR_CODES`. A stored message
never passes a ceiling: the schema and the Node's storage both refuse it.

## Task operations

Eleven operations in the `board` feature, on the CLI as `maia board tasks <leaf>`,
besides the [owner changes](#owner-changes):

| Operation             | Does                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `board.task.create`   | Posts a task at a path, with its root message and needs.                                                         |
| `board.task.plan`     | Creates the tasks of a plan at once, under one command ID.                                                       |
| `board.task.claim`    | Claims one task at its revision, or the next ready task.                                                         |
| `board.task.renew`    | Extends the lease of a claim the caller holds.                                                                   |
| `board.task.release`  | Gives a claimed task back as `ready`.                                                                            |
| `board.task.complete` | Completes a claimed task, with an optional result.                                                               |
| `board.task.fail`     | Fails a claimed task with a reason.                                                                              |
| `board.task.cancel`   | Cancels an open task: `triage`, `waiting`, `ready`, `claimed`, `in_review` or `blocked`.                         |
| `board.task.reopen`   | Reopens a `completed`, `failed` or `cancelled` task.                                                             |
| `board.task.list`     | Lists the tasks of a Workspace, of the tasks a Session holds, or of a Project, by path prefix, state and labels. |
| `board.task.show`     | Shows one task with its thread's messages, in pages.                                                             |

- **Changes:** every change carries a command ID: a retry with the same ID
  replays the first result, and a reuse with other input, or by another
  actor, is refused with `storage_conflict`. Each one writes a receipt and
  needs no confirmation, since release and reopen undo a claim and a settle.
  The receipt keeps the task without its text and labels, which its root
  message holds, so every valid task fits. A replay reads the text and
  labels, and the title from that text, as the root message holds them now,
  so a replay after a later update shows the newer text; a client checks a
  replay's text against its request only on the first answer. Every change to a task names the
  revision it expects and lands one revision on; a stale revision is refused
  with `board_revision_conflict`, which is not retryable: read the task again
  before another change.
- **Ready claim:** without a task id, a claim takes the next `ready` task,
  the highest priority first and then the oldest, under a path prefix,
  matched on whole segments (`dev` covers `dev/api`, not `devops`), that
  carries every label given and is kept for no person. When none is ready it
  is refused with `board_no_ready_task`, which a caller may retry later.
- **Lease:** 5 minutes by default, from 30 seconds to an hour. A claim returns
  a claim token once, in its first answer; the Node keeps only its digest, and
  no receipt or event holds the token. A retried claim with the same command
  ID is refused with `claim_lost` and changes nothing: the task stays claimed
  until its lease ends. Renew, release, complete and fail carry the token; the
  CLI reads it from standard input (`--claim-token-stdin`), never from its
  arguments. A claim whose lease ended reads as `ready` on the
  Node's clock, without a write, so anyone may claim it again; a settle with
  the old token is refused with `claim_lost` and changes nothing, and so is a
  settle after another claim.
- **Claimant:** the principal, or `<agent> via <principal>` with `as`. A
  Session acting through its own credential is named by the Node: its Session
  id and principal come from that credential, never from the request, and a
  Workspace the request names is checked against the credential's. `as` sets
  only the agent name, which defaults to the Session's role. No check reads that name: a settle needs the claim token
  and the task revision. A claim a Session holds ends for good when the
  Session stops, fails or is deleted, even if it is resumed; an ended
  Session cannot claim. A Session may hold any number
  of claims; it reaches only its own Workspace, and a worker Session cannot
  cancel or reopen.
- **Show:** pages the task's messages as `board.thread.show` pages a thread's,
  with the same `afterCursor`, `limit` (1 to 100) and `nextCursor`, and adds
  the `replyCount`, so a task with more than a page of replies is read in full.
- **Run ledger tasks:** reads show them; every change is refused with
  `board_ledger_owned`, since the Run ledger changes them.

## Dependencies and plans

- **Needs:** a task may wait on up to 8 other tasks of its Workspace's board,
  at any path (`maia board tasks create --needs <task-id>`, repeated). It
  starts `waiting` while one of them has not completed, and `ready` when all
  have. Each task shows its `needs` in the order given.
- **Ready:** the settle that completes a task readies, in the same
  transaction, every waiting task whose needs have now all completed: one
  revision on, with a `board.task.readied` event the completing command
  caused. No timer is involved, so a dependent is claimable as soon as the
  complete returns.
- **Failed or cancelled:** a task that fails or is cancelled readies nothing;
  its dependents stay `waiting` until it is reopened and completed.
- **Reopen:** a reopened task returns `ready`, or `waiting` while a task it
  needs has not completed. A reopen of a completed task leaves the tasks it
  readied as they are, claimed or not: readying happens once, at the
  complete, and no claim is ever taken back.
- **What a task may need:** a board task of the same Workspace. A Run ledger
  task is refused with `board_ledger_owned`, since the ledger records its
  completion without the board; a thread that is not a task, a task of
  another Workspace or an unknown id is `resource_not_found`.
- **Plan:** `board.task.plan` takes `tasks`, 1 to 32 entries, each with a
  `key` (as a Run ledger `clientKey`), a `path`, a `text` and optional
  `needs`, `labels` and `assignee`; the texts together hold at most 128 KiB.
  A `needs` entry that is a key of the plan names that task, and any other
  entry the id of a task already on the board. A key that is the id of a
  thread on the Workspace's board is refused with `board_plan_invalid`, so an
  entry never names two tasks. An unknown field, such as a misspelt `need`,
  fails the request schema.
- **Plan size:** the tasks of a plan take at most `MAX_BOARD_PLAN_JSON_BYTES`
  as compact JSON, 1,044,480 UTF-8 bytes: the Node API body limit of 1 MiB
  less 4 KiB of room for the rest of the request, which takes under 1 KiB.
  The per-field limits alone allow about 1.9 MB, which no request carries, so
  the schema refuses a larger plan at validation, not the transport at send.
  `maia board tasks plan` reads a file of up to 6 times that bound plus the
  `{"tasks":}` around it, since a character written as `\uXXXX` takes 6
  bytes, refuses more than `MAX_BOARD_PLAN_TASKS` tasks at once, and the
  schema then enforces the bound.
- **Plan checks:** the Node checks the whole plan before it writes: the
  Run ledger's graph check (`validateTaskDependencyGraph`, shared with
  `run.ledger.create`) refuses a key given twice, a self need, a cycle, more
  than 8 needs or dependents within the plan, more than 128 edges and a depth
  over 8; then each entry that is no key must name a board task of the
  Workspace. A refusal is `board_plan_invalid` and names the key and the
  entry, or `board_limit_exceeded` naming the task, and the plan creates no
  task.
- **Board graph check:** every write that sets needs (`tasks create
--needs`, a plan, a promote and a needs replace) runs one shared check over
  the board's stored needs, before any write. It refuses a cycle; a longest
  dependency path through a written task, its dependents above it, the task
  and its needs below it, of more than 8 tasks (the plan depth bound); and a
  need that would have more than 8 direct dependents (the plan dependents
  bound), counted across every command. A needs replace whose new needs are
  a subset of the task's current needs (the same set, or `--none`) adds no
  edge, so it can form no cycle, longer path or busier need: it passes even
  on a graph made before the check that is already over a bound. Every write
  that adds an edge passes the full check. A create, promote or needs
  replace is refused with `board_needs_invalid`, a plan with
  `board_plan_invalid`, each naming the problem. A new need closes a cycle
  exactly when the task is reachable from it, so the cycle walk has no depth
  cut-off, since an older graph may be deeper than the bound, and visits each
  task it reaches once; the depth walks stop one level past the depth bound.
  So the work under the writer lock is bounded by the depth bound and by the
  distinct tasks reached, not by the board's size. A complete readies one
  level, the waiting tasks whose needs have now all completed: at most 8 rows
  and events.
- **Plan replay:** the plan writes one receipt on the board (target type
  `board`) and a `board.task.created` event per task. A retry with the same
  command ID creates no task and answers with the first run's tasks, as
  `delivery: "duplicate"`; the same command ID with another plan is refused
  with `storage_conflict`. The CLI makes a fresh command ID for each run
  unless `--command-id` names one, so a rerun that must create nothing passes
  the first run's ID.
- **Assignee:** a plan task's `assignee` keeps it for one Agent, named by its
  Agent id (`agent_` and 32 hex digits) and refused with `board_plan_invalid`
  unless it is an active Agent of the Workspace's Project. Only a Session
  started from that Agent claims it; the request's `as` never counts: see
  [Owner changes](#owner-changes).
- **Roles:** a worker Session may create a task with `needs`, but not plan:
  `board.task.plan` is not in the worker role, so the `maia-worker` Skill,
  which is at its byte budget, needs no change.

## Owner changes

Four operations in the `board` feature that only the board's owner makes:
today the operator. A Session's credential is refused with `role_denied`, and
none of them is in the worker or orchestrator role, so the worker Skill and
its MCP tools do not change.

| Operation                  | CLI                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `board.task.assign`        | `maia board tasks assign <task-id> (--for <agent-id> \| --person <principal-id> \| --pool)` |
| `board.task.update`        | `maia board tasks update <task-id> [--text] [--label] [--path] [--priority] [--state]`      |
| `board.task.promote`       | `maia board tasks create <thread-id> --workspace <workspace-id>`                            |
| `board.task.needs.replace` | `maia board tasks needs <task-id> (<task-id>... \| --none)`                                 |

- **Assign:** `assignee` keeps a `triage`, `ready` or `waiting` task for one Agent of
  the Workspace's Project; an unknown Agent, one of another Project, or one
  whose latest revision is disabled is refused with `resource_not_found`
  naming it. The Node applies the rule a Session start applies, so a task is
  never kept for an Agent none of whose Sessions could claim it. `pool: true` clears the
  assignee, so anyone who can claim may take the task. A claimed task is
  refused with `board_state_conflict` until it is released or its claim
  lapses, and so is a finished one. The change compares the task's revision
  and records a `board.task.assigned` event. `personAssignee` keeps the task
  for one person instead, named by principal id: only that principal claims
  it by id, and a ready claim passes it by. A task names an Agent or a
  person, never both.
- **Update:** see [the task model](#task-model).
- **Who claims an assigned task:** a Session created from the assigned Agent,
  which the Node reads from its own record of the Session (`session_agents`),
  never from the request. The request's `as` only labels the actor and never
  matches; the operator without a Session, a Session created from no Agent and
  a Session of another Agent are refused with `board_task_assigned`, and a
  ready claim under a path passes the task by. Every local Session acts for
  the operator, so an Agent of the Workspace's Project is an agent of the
  board's owner.
- **Promote:** turns a thread of the named Workspace's board that is not a
  task into a task with the same id: `ready`, or `waiting` while a task in
  `needs` has not completed. The root message, its text, author, labels and
  path, and the replies stay as they are. A thread that is a task already is
  refused with `board_state_conflict`, a Run ledger thread with
  `board_ledger_owned`, and another Workspace's or an unknown thread with
  `resource_not_found`. Its `needs` pass the create checks and the board
  graph check. The receipt is the task's at revision 1, with a
  `board.task.promoted` event.
- **Needs replace:** replaces every task a `ready` or `waiting` task waits on;
  an empty list leaves it waiting on none. Each need passes the create
  checks, then the [board graph check](#dependencies-and-plans): a cycle
  through any edge on the board, or a self need, is refused with
  `board_needs_invalid` naming the task it found, before any write. The task
  then reads `ready` when every new need completed, else `waiting`, one
  revision on, with a `board.task.needs.replaced` event; a claimed or
  finished task is refused with `board_state_conflict` naming its state.
- **CLI forms:** `tasks create` takes either `--path` and `--text` for a new
  task, or one positional thread id; `--path`, `--text` and `--label` with a
  thread id are refused, since the thread keeps its own.

## Task model

TASK-MODEL-1 adds what a person needs to run the board as a work queue,
with no new MCP tool for a Session: its `board_task_create` and
`board_task_list` inputs keep their schema (`sessionToolInputEffectSchemas`).

- **Triage:** `create` with `triage: true` files the task as `triage`; no
  claim takes it until a person accepts it. A Session may file into triage
  but may not set a priority (`role_denied`).
- **Priority:** `urgent`, `high`, `normal` or `low` on create and update; a
  task without one, and every task stored before v155, is `normal`, so the
  old oldest-first order holds among them.
- **Update:** `board.task.update` is the owner's change to a task's `text`
  (its title is the first line), `labels`, `path` or `priority`, or a move of
  its `state`, at least one: `accepted` takes a `triage` or `blocked` task to
  the backlog (`ready`, or `waiting` on a need) and clears any claim;
  `in_review` moves a claimed task to review and `claimed` moves it back,
  with a fresh default lease when its lease ended during review.
  It compares the revision, replays by command ID and writes a receipt and a
  `board.task.updated` event. A move from another state is refused with
  `board_state_conflict`.
- **Review:** an `in_review` task keeps its claim and claim token, so its
  holder still completes or fails it, but it never lapses to `ready` and no
  ready claim takes it. When the claimant Session ends, the task reads
  `blocked` with a `session.ended` entry, lease or not, and its token is
  refused with `claim_lost`.
- **Session-bound claim:** a claim the Node makes for a Session it starts for
  a task has no lease (`claim.binding: "session"`, no `leaseExpiresAt`): it
  holds until that Session ends, and then the task reads `blocked`, not
  `ready`, so a person decides before anyone else takes it. No request names
  this binding; a claim through the API is always a lease.
- **Activity:** `board.task.show` returns the task's `activity`, oldest
  first, up to the last 100 entries: when, which `kind` of change, the
  `fields` an update changed, the actor, the `origin` (`maia` for a request,
  `node` for the Node's own change such as a Session's end, `sync` for a
  synced copy) and the revision. The log is append-only in storage. An
  `external` actor names a synced account by provider and login for display
  only: it never authorizes a change.

## Message and thread operations

Four operations in the `board` feature, on the CLI as `maia board post`,
`reply`, `read` and `show`:

| Operation             | Does                                                             |
| --------------------- | ---------------------------------------------------------------- |
| `board.message.post`  | Starts a thread under a path with a text and optional labels.    |
| `board.message.reply` | Adds a message to an existing thread, a task's included.         |
| `board.path.read`     | Lists the threads under a path, newest activity first, in pages. |
| `board.thread.show`   | Shows one thread with its messages in order, in pages.           |

- **Post:** the thread is not a task, so it never appears in `board.task.list`,
  and `board.task.show` and `board.task.claim` refuse it as not found. It makes
  the Workspace's board when there is none. The author is the actor.
- **Reply:** any thread takes a reply, including a task's and a Run ledger
  task's. A reply never changes a task's state, revision, claim or lease, and
  leaves the ledger as it was. An unknown thread, or one of another Workspace
  for a Session, is `resource_not_found`.
- **Limits:** a post and a reply pass through `boardMessageLimitRefusal` and are
  refused with `board_limit_exceeded` before anything is written.
- **Changes:** a post and a reply are reversible, carry a command ID and write
  a receipt on `board_thread`, whose id is the thread's. A retry with the same
  ID replays the first result, and a reuse with other input is refused with
  `storage_conflict`. The receipt keeps the new message's id alone: a
  message's text and labels, once escaped, can approach the 64 KiB cap on a
  receipt's result, so a replay rebuilds the message from the board. The events
  `board.message.posted` and `board.message.replied` name the thread and
  message, never the text.
- **Read:** the path matches on whole segments (`dev` covers `dev/api`, not
  `devops`). A thread's activity is its newest message, so a reply moves it to
  the top. An item has the root text's first line as an `excerpt` of up to 120
  characters, the task `state` when the thread is a task, the `replyCount` and
  the `lastActivityAt`. A page holds 1 to 100 items; `nextCursor` is opaque and
  appears only when more items follow. A Workspace with no board yet reads as
  empty; an unknown Workspace is refused with `resource_not_found`, as a post
  refuses it.
- **Walk:** a walk follows `nextCursor` and never repeats a thread. Activity
  orders the pages, so a thread that gets a reply during the walk moves above
  the cursor and the walk may miss it; the next read from the top shows it.
- **Show:** the messages come in order, 1 to 100 a page, with a `nextCursor`
  when more follow. The `task` summary, with its state and lease, appears
  exactly when the thread is a task.
- **Text:** a `post` or `reply` text that starts with `--` follows the CLI's
  `--` terminator, as in `maia board post dev -- "--- notes"`. A text view puts
  `| ` before every line of a message, so a message never reads as a header.
- **Actor:** every operation takes `as`, a label for the agent. A Session's
  authors read as `<agent> via <principal>`, and a Session acting through its
  own credential is named by the Node from that credential, never from the
  request. A read echoes the actor it ran as and the name never adds access: a
  Session still reaches its own Workspace only.
- **Roles:** a worker Session may post, reply, read and show.

## Run ledger migration

A Run ledger task is a board task: the thread and its root message take the
task's id and its objective, in the path `runs` of the Workspace's board. The
ledger's records and reads do not change. A ledger task's derived state reads on
the board through `BOARD_TASK_STATE_OF_LEDGER_STATE`:

| Run ledger  | Board       |
| ----------- | ----------- |
| `blocked`   | `waiting`   |
| `ready`     | `ready`     |
| `active`    | `claimed`   |
| `succeeded` | `completed` |
| `stopped`   | `failed`    |

A board `blocked` is a hold for a person, which the ledger has no state for.
