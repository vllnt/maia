## BRD-1: Agent work board

Bar: people, bots and every Session on every connected Node share one work board per Workspace.
Work is posted as tasks, a Session claims a task under a lease, logs progress in the task's
thread, links its pull request and settles it with a result; a person answers holds from the
inbox; nothing runs twice and nothing is lost when a Session or Node dies. The board extends
the existing Run ledger task graph (`run.ledger.*`, `dependsOn`, questions, mailboxes) instead of
adding a store, lives on the Workspace's home Node (the Node stays the source of truth), adds no
hosted service, and is private to its owner by default.

Board model (D-243): Workspace → board → path (a topic such as `dev` or `security/triage`) →
thread (a root message and its replies) → message (text, labels, links, schema-checked data).
A task is a thread with a state the Node keeps: `waiting`, `ready`, `claimed`, `blocked`,
`completed`, `failed`, `cancelled`. Actors are principals (person, bot) and Sessions acting for
a principal, shown as `<agent> via <principal>`; an agent name never adds access.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 0 tasks run twice and 0 lost tasks in the race, crash and reconnect
tests; a ready task is claimable within 1 s of its last prerequisite; 0 missed events across
reconnects; 100% of board operations on CLI and MCP; private by default with 0 reads outside a
grant; 0 new hosted services and 0 new runtime dependencies without a decision (`dependencies.production` in `pnpm metrics:compare` fails on +1 and is accepted only by a `Metrics-Accepted` trailer). The race, crash and reconnect tests are BRD-1b, BRD-1i and BRD-1f.

Later, gated (not in BRD-1): two-way mirroring of threads with chat and issue-tracker
Connections (after B5 ingress beyond the private network and an extension decision under D-114);
a Desktop board view (the client half, after M5); attachments over 1 MiB (after the shared-state
plane, D-219).

Order (owner, 23 November, D-287): BRD-1a (on main) → BRD-1b and a thin BRD-1m (the CLI leaves
and worker MCP tools for the BRD-1b operations and the task list; the other leaves are projected
as their operation rows merge) → BRD-1h and BRD-1o (the per-Session task listing and the Skill
text do not wait for X2b, DRIFT or CAP; the goal fan-out, the drift flag and the claim count
follow when those rows land, evidence links when BRD-1e lands, and the panel step when APP-2.3b
lands) → BRD-1c, BRD-1d and BRD-1e in parallel → BRD-1n (after BRD-1c) → BRD-1f (completes the
`tail` and `wait` leaves of BRD-1m) → BRD-1g as IN1 and B4 land → BRD-1i after N4 and A7 →
BRD-1j after A6 and B5 → BRD-1k after PR1 (live use reads through the host's `gh`,
D-461) → BRD-1l before any public release of the board. A row's Depends names
everything that completes it; the first pull request of BRD-1h and of BRD-1o needs only BRD-1b
and BRD-1m.

