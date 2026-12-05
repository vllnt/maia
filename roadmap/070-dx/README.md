## DX: ship velocity (standing, every phase)

Five metrics, kept as a running series on the tracking issue: (1) time from merge to canary
installed on Nodes (while CP1 blocks npm canaries, measured against the documented local-canary
install of that commit), (2) PR CI wall time, (3) local loop time for lint, typecheck and test of a
typical change set, (4) flaky tests in the stated window, (5) failed or rolled-back Node updates and
any dropped Session.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

