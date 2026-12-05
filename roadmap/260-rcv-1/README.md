## RCV-1: Recovery after a restart, crash or update

Bar: after a Node restart, crash (`kill -9`) or update, every Session that was working shows that it
recovers on every client, its cut turn continues with a note to the agent, queued messages and open
questions survive, parents are still woken, and `resume` returns only once the Session is ready.
Recovery starts within 1 s of the Node being ready. Measured on a Dev Node with the stand-in
executor: the Node is ready 0.26-0.53 s after a kill and 6 cut Sessions run again 0.36-0.44 s
later, so the slices below close the gaps that measurement found, not its latency.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

