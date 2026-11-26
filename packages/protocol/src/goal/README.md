# Goal protocol

Source candidate for a Session's goal (`GOAL-1`, `X2b`): the objective, the
numbered definition of done, the state and the budget a person or the
Session's parent sets for one Session. The Node keeps it in its database and
hands it to the executor at the start of an activation and whenever it
changes.

## Operations

| Method            | Kind     | Exposure   | Receipt | Revision guard |
| ----------------- | -------- | ---------- | ------- | -------------- |
| `goal.set`        | mutation | human only | yes     | no             |
| `goal.show`       | read     | human only | no      | no             |
| `goal.update`     | mutation | human only | yes     | yes            |
| `goal.clear`      | mutation | human only | yes     | yes            |
| `goal.mark`       | mutation | human only | yes     | yes            |
| `goal.transition` | mutation | human only | yes     | yes            |

A person sets a Session's goal, and an orchestrator Session reaches the goals
of its own children through its credential (D-334). A Session never changes
its own goal, so no Agent definition requests these operations and the Node
refuses a change a Session sends for its own goal with `role_denied`.

## Goal

- The text is 1 to 131072 UTF-8 bytes (`MAX_GOAL_TEXT_BYTES`) and is not only
  whitespace.
- `digest` is the SHA-256 of the UTF-8 text, as `sha256:` and 64 lower-case
  hex digits.
- `revision` counts the Session's goal record. The first goal is `1`; every
  set, update and clear advances it by one, and a clear never resets it. A
  revision is never reused.
- `setAt` is when the text was applied by a set or an update.
- `dod` holds 0 to 32 definition-of-done lines (`MAX_GOAL_DOD_LINES`), numbered
  from 1 in order. A line is one line of 1 to 1024 UTF-8 bytes
  (`MAX_GOAL_LINE_BYTES`). `done` is `null` until `goal.mark` sets it to the
  time, the actor and the evidence reference.
- `state` is one of `GOAL_STATES`: `active`, `paused` and `blocked` are open;
  `done`, `failed`, `cancelled` and `budget` end the goal until a clear.
  `goal.transition` takes every state but `budget`, which the Node alone sets.
  `done` needs every line marked.
- `budget` is `null`, or a `limit` from 1 to 10,000 in a named `unit`
  (`turns` is the only one) with what the Session has `used`. Once `used`
  reaches `limit`, the next turn is refused with `goal_budget_exhausted`, the
  goal moves to `budget` and the Node stops the Session.

## Reads and receipts

- `goal.show` returns the goal and the record's `revision`. After a clear,
  `goal` is `null` and `revision` is the clear's revision. A Session that never
  had a goal returns `null` for both.
- Each mutation returns a receipt for the target `session-goal` (the Session's
  ID) at the new revision. `goal.update` and `goal.clear` name the
  `expectedRevision` they replace, and the new revision is one past it.
- `goal.set` is refused while a goal is active, and `goal.update` and
  `goal.clear` are refused while none is; the Node answers with its existing
  `storage_conflict` and `resource_not_found` codes. A stale
  `expectedRevision` is a `storage_conflict`.
- A command ID used again with the same input returns its first receipt. A
  `goal.set` or `goal.update` replayed after a later change answers
  `storage_conflict` ("The Session goal changed after this command; read it
  with goal show."): the receipt keeps only the digest and the revision,
  because a goal may exceed the journal's 64 KiB result cap, so the Node
  cannot rebuild the text the command wrote. The caller reads `goal.show`.
  A `goal.clear` replay carries no text and always answers.

## Sessions

A goal reaches Claude Code and Codex Sessions only: the Node hands it to the
executor at the start of an activation and whenever it changes. A Pi Session
has no executor, so `goal.set` and `goal.update` for one answer
`command_not_implemented` ("Goals reach Claude Code and Codex Sessions
only.") and write nothing. `goal.show` and `goal.clear` stay open to every
Session.

## Event

`goal.changed` is a public event kind, one per mutation, with a strict payload:

```json
{
  "change": "set",
  "digest": "sha256:...",
  "previousRevision": null,
  "revision": "1",
  "sessionId": "..."
}
```

- `change` is `set`, `updated`, `cleared`, `marked` or `transitioned`. A
  `marked` change carries the `line` it marked and a `transitioned` change the
  `state` it reached, including the Node's own move to `budget`; no other
  change carries either.
- `previousRevision` is `null` for the Session's first goal alone, whose
  revision is `1`. Every other change is one revision past the previous one.
- `digest` is the new text's digest, and `null` after a clear.
- The text is never in the event. A reader that may read the goal calls
  `goal.show`.
