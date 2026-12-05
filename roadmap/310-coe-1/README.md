## COE-1: Coexistence with another session manager

Bar: Maia and another session manager on the same machine drive the same harness sessions, each from its own interface, so a move to Maia is gradual, one session at a time, and not a cutover (owner, 28 November 2026, D-426). The design, its limits and the command grammar are on the [coexistence page](./docs/operations/coexistence.mdx).

Rules for every row (D-426):

- A native harness session is attached in place by its runtime and native id. It is never copied and never forked.
- One driver sends turns at a time, under a single-writer lease kept in the Maia store, with an expiry.
- Before every turn Maia checks the lease against what the runtime itself shows: its process record, the open session file and its writer lock.
- While another driver holds the session, Maia shows it read-only and follows new turns from the runtime's files.
- Evidence Maia cannot read means read-only: Maia fails closed.
- Maia never writes a runtime session file itself; only the harness process Maia runs does. Maia backs off when it sees another writer during its own turn.

The limit, stated plainly: the lease binds Maia alone. Another driver does not read it, so a driver that ignores it is detected, not prevented. Two drivers that send at the same moment can still both reach the runtime before Maia sees the second one; COE-1d bounds what Maia does next, and COE-1f measures the result.

What main holds, read in the code at e5ce8bd2 (nothing in this section was run): `discovery.sessions.list`, `session.adopt.preview`, `session.adopt.confirm` and `session.history.read` (`packages/protocol/src/discovery/feature.ts`), with `maia import scan`, `maia session adopt`, `maia session import` and `maia session history read`. An adoption already keeps the native id and resumes the harness on it, with no copy. COE-1 extends these operations and their one claim table; it builds no second path. `maia.migration/v1`, MIG-1 and the headless rule D-424 are planned in the [HLS section](#hls-headless-setup-configuration-and-migration); COE-1g depends on MIG-1a.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 1 claim per native session and 0 copies; 0 turns sent by Maia without the lease; 100% of the session file's lines parse after the two-driver test, with 0 interleaved turns; 4 of 4 journal events; 0 bytes of a runtime session file written by the Node; 1 guide that moves one session at a time.

