---
name: maia-sessions
description: >
  Create, list, inspect and follow Maia Sessions through the public CLI, on
  this machine or on a named Node with --node. Use when an agent needs to start
  or watch coding work, read a Session's state, or recover after a retry.
---

# Maia Sessions

A Session is one unit of coding work on a Maia Node. Maia Node owns its state;
the CLI only reads and requests changes. Confirm each command on
`maia help session --json` before use.

## Rules

1. Pass `--json`. A result, or a merged list with `ok: false`, is on stdout:
   check `ok`, `error` and each `result.result.nodes[].error` before calling a
   list complete. A plain refusal is JSON on stderr with empty stdout.
2. Use exact ids. Never infer a Project, Workspace or Session from the working
   folder or a previous answer.
3. Add `--node <name>` to reach a remote Node. `--node local` names this
   machine. See the maia-node Skill.
4. A mutation names itself with `--command-id <id>`. After exit code 76
   (outcome unknown), run `maia receipt show <command-id>` before any retry,
   and retry with the same id.
5. A change to an existing Session carries its current
   `--expected-revision <revision>`; `session start` and `session turn send`
   read it when none is named. Exit code 75 also covers a full or held Node
   and guard limits, so read `error.code` first. For `revision_conflict`
   or `storage_conflict`, read the Session again and retry at its current
   revision only if it is idle and the change still applies; else observe or
   report. For `saturated`, `held` or `guard_*`, wait or report; never raise a
   guard.

## Implemented

```sh
maia --json session list --project <project-id>
maia --json session show <session-id>
maia --json session create --workspace <workspace-id>
maia --json session events list --session <session-id>
maia --json session observe <session-id>
```

`session list --all` lists Sessions of every Project. Without `--node` it also
merges the registered remote Nodes, and each row names its Node. A page cursor
(`--after`) pages one Node, so pass `--node <name>` with it. `--attention`
filters to Sessions that need attention.

## Source candidates (release-disabled)

These work from a source build only. Use them when the caller accepts that.

```sh
maia --json session search <query> --project <project-id> --limit 10
maia --json session placement show --harness <executor-id>
maia --json session defaults show --project <project-id>
maia --json session spawn <session-id> --harness <executor-id> --workspace <workspace-id> --to-node <name> --yes
maia --json session stop <session-id> --expected-revision <revision> --children
maia --json session reconcile <session-id>
maia --json session start <session-id> --wait
maia --json session wait <session-id> --until running --timeout 5m
maia --json session turn queue <session-id>
maia --json session approval list --session <session-id>
```

Send prompt text on stdin with `--prompt-stdin`, never on the command line.
Exit code 74 means a wait reached its deadline.

A create with a first message that names no harness, account or agent takes
your last Session's harness, account, model and effort in the Project;
`session defaults show` prints them. A named option wins. `error.code`
`session_default_stale` means that account no longer takes Sessions: name
`--harness` or `--connection`.

`session placement show` asks every Node (or the one `--node` names) whether it
can take a Session of an executor: `ready`, `login`, `reason` and capacity. A
Node that is not ready also sends `refusal`, the limit as fields: `code`, and
where they apply `saturation`, `resource`, `measured` and `required`. Match on
those, never on `reason`. A
Node that did not answer is `unknown`, never ready. Maia never places a Session
for you: read the answers, pick one Node, and pass `--node <name>` to
`session create`. A create on a Node without the executor signed in is refused
with the reason, and no other Node takes it instead.

`session spawn` starts a child of one of your Sessions on any executor and any
Node, after a preview (`--dry-run` shows it, `--yes` confirms). The child never
holds more host authority or a wider permission mode than its parent; a wider
request is refused with `session_spawn_wider` (exit 77), and nothing is
created. `session stop --children` stops the parent, then its running children
on every Node; a child on a Node that did not answer is named with its error,
never counted as stopped. A child on another Node that stays silent past the
12 s deadline is marked orphaned on the parent's Node (`session show` lists
it); `session resume` refuses it with `session_child_orphaned` until
`session reconcile <parent-session-id>` reaches its Node and stops it.

Each Node caps spawned children: depth 3, fan-out 8 and 4 live children per
parent by default, counted across every Node. The next child past a cap is
refused with `spawn_depth_exceeded`, `spawn_fan_out_exceeded` (exit 70) or
`spawn_concurrency_exceeded` (exit 75, retry once a child ends).
`session spawn-caps show` prints the caps; only a person raises them, with
`session spawn-caps set` and its confirmation. Never ask to raise a cap to fit
your plan: split the work or wait for a child to end.

## Do not

- `session observe` is one snapshot and exits 0. To watch a Session, re-run it
  at a sensible pace; `session wait` is release-disabled.
- Do not read a worker's files or terminal to learn its state; read the Session.
- Do not delete or retire a Session unless the caller asked for it.
