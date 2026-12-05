## REC-1: Snapshot and restore

Bar: a person can take a verified snapshot of a Node's store and restore it onto the same or a fresh
Node, with a digest that must match. Update-time rollback (ZU1c) keeps its own path; this milestone
is the on-demand command self-hosters and a managed host both use. REC-1 is not in Goal v2; it may
run in parallel with Phase 1 once ZU1c is done.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 1 matching digest after restore; 0 live restores without confirmation;
1 green drill per canary.

