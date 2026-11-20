# Board protocol

Source candidate for the agent work board model (`maia.board/v1`, BRD-1a,
D-243): the records people, bots and Sessions share to post and track work.
This scope holds schemas and limits only. It has no operations yet; the task,
claim and lease operations arrive with BRD-1b.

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
that text to `board_limit_exceeded` (`BOARD_ERROR_CODES`). A stored message
never passes a ceiling: the schema and the Node's storage both refuse it.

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
