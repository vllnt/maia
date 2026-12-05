## M2: one place, many runners

Bar: every Session on every connected Node is reachable from one client (`maia session list --all-nodes`, N1), and a Node outage never
looks healthy (`maia node list` shows `unknown`, N1). A move never runs a turn twice (S1 lands in M0; S1-SAFE qualifies it).

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

