# Board protocol

Source candidate for the agent work board model (`maia.board/v1`, BRD-1a,
D-243): the records people, bots and Sessions share to post and track work,
and the task operations with claim and lease (BRD-1b).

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
- **Task state:** `waiting`, `ready`, `claimed`, `blocked`, `completed`,
  `failed` or `cancelled`, kept by the Node.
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

Ten operations in the `board` feature, on the CLI as `maia board tasks <leaf>`:

| Operation             | Does                                                          |
| --------------------- | ------------------------------------------------------------- |
| `board.task.create`   | Posts a `ready` task at a path, with its root message.        |
| `board.task.claim`    | Claims one task at its revision, or the oldest ready task.    |
| `board.task.renew`    | Extends the lease of a claim the caller holds.                |
| `board.task.release`  | Gives a claimed task back as `ready`.                         |
| `board.task.complete` | Completes a claimed task, with an optional result.            |
| `board.task.fail`     | Fails a claimed task with a reason.                           |
| `board.task.cancel`   | Cancels a `ready`, `waiting` or `claimed` task.               |
| `board.task.reopen`   | Reopens a `completed`, `failed` or `cancelled` task as ready. |
| `board.task.list`     | Lists a Workspace's tasks by path prefix, state and labels.   |
| `board.task.show`     | Shows one task with its thread's messages.                    |

- **Changes:** every change carries a command ID: a retry with the same ID
  replays the first result, and a reuse with other input, or by another
  actor, is refused with `storage_conflict`. Each one writes a receipt and
  needs no confirmation, since release and reopen undo a claim and a settle.
  The receipt keeps the task without its text and labels, which its root
  message holds, so every valid task fits. Every change to a task names the
  revision it expects and lands one revision on; a stale revision is refused
  with `board_revision_conflict`, which is not retryable: read the task again
  before another change.
- **Ready claim:** without a task id, a claim takes the oldest `ready` task
  under a path prefix, matched on whole segments (`dev` covers `dev/api`, not
  `devops`), that carries every label given. When none is ready it is refused
  with `board_no_ready_task`, which a caller may retry later.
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
- **Run ledger tasks:** reads show them; every change is refused with
  `board_ledger_owned`, since the Run ledger changes them.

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
