## MEM-A: Agent memory

Bar: an Agent and its Sessions keep what a person or the Agent chose to remember across turns,
compaction, restarts, Session moves and Routine fires, and every read names its scope and stays
inside its principal's access. MEM-A is not the `MEM` row (the Phase 1 memory-pressure guard for
the Node process); they share only the word. Storage (owner, 23 November): the source of truth is
the Node store, the same SQLite database as Sessions and events, not files, and each entry carries
its scope, source, timestamp and approval state. Scopes nest as Session, Agent, Project and
Workspace; the Project scope is PRJ-1c. A Markdown file (MEM-A6) is a projection of the store that
a person can read, edit and keep in git, never a second authority. Memory reaches an engine on
three paths (MEM-A4): at Session start, ahead of each turn, and on demand through a tool. A write
an Agent proposes to any scope other than its own Session waits for a person by default (the D-224
confirmation rule); the notes and summary it writes in its own Session are approved at once. Text
that looks like a secret is refused at write, export and import (SEC), forget takes an entry out
of every later read and injection (MEM-A4 says what an open conversation that already holds it is
told), and events and hooks carry ids and kinds, never memory text. MEM-A adds no dependency and no
hosted service: relevance uses the Node's existing store with a bounded, deterministic selection,
so there is no vector database and no embedding service. It moves Agent memory (D-224) out of
Later, gated, and starts after APP-2.3s, which D-278 defers until after the 24 November dogfood.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

Order: MEM-A1 (after APP-2.3s and SEC, so after the 24 November dogfood) → MEM-A2 and MEM-A3 in
parallel (MEM-A3 also needs IN1) → MEM-A4 and MEM-A5 in parallel (MEM-A5 also needs APP-2.3b) →
MEM-A6, which needs MEM-A3, PRJ-1c and SEC and so may run beside MEM-A4 and MEM-A5. PRJ-1c is the
Project scope and needs MEM-A1 and MEM-A3; until it lands, nothing writes the Project scope.
MEM-A4 may land one path per pull request (the turn block, then Session start, then the tools);
its first pull request needs only MEM-A2, MEM-A3 and H1a, and the row is done when the contract
test of each engine passes all three paths.

