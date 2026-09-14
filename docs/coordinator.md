# Maia Coordinator

Status: Phase 0 source slice. Later phases are a plan, not implementation.

Coordinator is Node-owned Project work. CLI and `@maiaos/sdk` are the
interface. Desktop, mobile, and voice only project those operations. There is
no standalone web control app and no second scheduler.

## Implemented today

- `project.context.record`
- `project.context.list`
- `project.context.show`

These persist user-authored notes that outlive Sessions. Authenticated CLI
`--body-stdin` is the confirmation. Notes are not Workspace rules, not `.maia`
intent, and not the project page.

```text
maia project context record <project-id> --body-stdin [--command-id <id>]
maia project context list <project-id> [--limit <1..100>] [--after <cursor>]
maia project context show <note-id>
```

## Not implemented

- Coordinator Session spawn to Pi or Maia Agent
- Voice `ask` targeting a coordinator Session
- Unopinionated project page / canvas
- Subscriptions / schedule source registry

## Later phases

1. Dogfood: one coordinator Session, visible chat, voice `ask` to that Session,
   `session.spawn` with `harness=pi` or `harness=maia-agent`.
2. Project page: `project.page.show` / `put`, markdown or sandboxed HTML, no
   required widgets, opening does not execute.
3. Listeners: static source registry, schedule only, pause, skip missed ticks.
