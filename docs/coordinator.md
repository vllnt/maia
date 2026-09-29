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

## Target architecture and delivery owners

The Phase 0 notes above do not establish autonomous coordinator availability.
Maia, Workspace and Project coordinators share one scoped implementation with
LLM + Jev; their owners, context, grants and budgets differ. Execution workers
remain LLM-only. Canonical decisions and acceptance live in:

- [Swarm routing and feedback](./maia-swarm/architecture.md#router-first-execution-and-attention):
  roles, bounded plans, parallel work, acknowledgements and attention policy.
- [Node context and journals](./maia-node/architecture.md#session-context-graphs-and-linked-journal-views):
  authoritative records, scoped context preparation and linked input/execution views.
- [Presentation runtime](./clients/presentation-runtime.md): SDK-driven json-render
  views, independent client focus and admitted text/voice delivery, not arbitrary HTML.
- [Roadmap](../ROADMAP.md): R3 coordinator ownership/execution, R4 learning,
  R8 admitted routines, R9a presentation and R10 evaluation/routing qualification.

These replace the earlier parallel page/listener/harness-selection phase proposal.
New operations or backend choices require the normal protocol-first delivery;
this index neither registers them nor duplicates their implementation sequence.
