## M0: land the work in flight

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

M0 exits when every row of this section has State On main, its Check passes when the lead reruns it on origin/main with green PR CI, and `gh pr list --state open` shows 0 pull requests naming an M0 slice ID. "Review (landing)" means the work
is built on a local branch that is not yet pushed.

