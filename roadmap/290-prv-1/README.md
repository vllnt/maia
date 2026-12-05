## PRV-1: Additional agent CLI executors

Bar: every additional agent CLI that has a headless or ACP contract, and that this milestone
lists, is one native adapter folder (`services/node/src/harness/<name>/`) or one ACP registry
entry, plus the H7 checklist. The UI and policy never branch on an executor id; clients take
labels and capabilities from `executors.list`. A CLI already listed in the installed-harness
catalog is not an executor until its adapter lands. D-245 records the owner's 19 November
request to add these adapters, starting with the first catalogued CLI that is not yet an
executor, plus the union of other headless CLIs comparable control apps already run, plus
CLIs they lack that still meet the suite (including local-model CLIs). PRV-1 is not in Goal
v2. Native adapters follow H7; ACP-speaking CLIs also use H4 (D-245 lifts the earlier
deferral for that path). H3 and H7 own the replay suite and the add-a-harness check and run them over every registered executor; a PRV-1 row proves its own executor id green in them and adds no second suite.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: every listed CLI is a registered executor or an ACP registry
entry; 9 of 9 H3 scenarios, or a declared fallback, for each one; 0 UI or policy branches on
an executor id; a missing binary reports unavailable with the reason; 0 missing H7
registration points. Further CLIs that later pass PRV-1a enter through H7 or the ACP
registry, without a new milestone.

