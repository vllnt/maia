## SLEEP-1: Idle stop and wake

Bar: a Session or standing agent can stop when idle, keep its files and state, and start again on a
message or a schedule, without losing work. This is the Node-side contract a managed host uses for
an always-on agent computer. It is not in Goal v2; it follows A2, A6 and B5.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 0 work lost across an idle-stop and wake; 3 of 3 wake kinds resume the
same Session id; resume within 10 s.

