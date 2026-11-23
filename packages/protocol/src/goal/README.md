# Goal protocol

Source candidate for a Session's goal (`GOAL-1`): the objective a person sets
for one Session. The Node keeps it in its database and hands it to the
executor at the start of an activation and whenever it changes.

## Operations

| Method        | Kind     | Exposure   | Receipt | Revision guard |
| ------------- | -------- | ---------- | ------- | -------------- |
| `goal.set`    | mutation | human only | yes     | no             |
| `goal.show`   | read     | human only | no      | no             |
| `goal.update` | mutation | human only | yes     | yes            |
| `goal.clear`  | mutation | human only | yes     | yes            |

A person sets a Session's goal. An agent never changes its own goal, so no
operation is open to an agent.

## Goal

- The text is 1 to 131072 UTF-8 bytes (`MAX_GOAL_TEXT_BYTES`) and is not only
  whitespace.
- `digest` is the SHA-256 of the UTF-8 text, as `sha256:` and 64 lower-case
  hex digits.
- `revision` counts the Session's goal record. The first goal is `1`; every
  set, update and clear advances it by one, and a clear never resets it. A
  revision is never reused.
- `setAt` is when the text was applied by a set or an update.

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

- `change` is `set`, `updated` or `cleared`.
- `previousRevision` is `null` for the Session's first goal alone, whose
  revision is `1`. Every other change is one revision past the previous one.
- `digest` is the new text's digest, and `null` after a clear.
- The text is never in the event. A reader that may read the goal calls
  `goal.show`.
