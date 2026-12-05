## CUT-1: Dogfood cutover

Bar: after the Goal v2 Phase 1 exit, our own development moves from the current external
session-manager app to Maia headless (CLI first). The first cutover is the repository managers on
the first private host that already runs them. A written parity checklist has no undeferred gaps; the
host then runs on Maia for a measured window with no dropped Sessions; a documented rollback returns
to the previous manager without lost work. D-247 records the owner's 19 November request. CUT-1 is
not in Goal v2 Phase 1.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 0 undeferred parity gaps; 14 consecutive days with 0 dropped Sessions
on the first host; rollback within 60 min with 0 lost Sessions.

