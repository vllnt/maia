## M1: meta harness, any harness on one contract

Bar: a native harness is one adapter folder (`services/node/src/harness/<name>/`) plus the H7
checklist; an ACP agent is one registry entry. The UI and policy never branch on a harness name;
clients take labels and capabilities from `connection.executors.list` (`maia executors list`); the harness-literal lint stays at 0 findings in `pnpm lint`.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

