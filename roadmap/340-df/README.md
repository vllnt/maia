## DF: dogfood on our own setup

Bar: Maia replaces the bot routines and agents on our own hosts, on a compressed plan with dated
milestones (D-282, D-283; dates in Paris time). Rows A to E build in parallel task sessions, each
in its own worktree with a pull request to main; everything else waits until after the dogfood. A
slipped date gets its reason and new date in the lead's handoff log.

Dogfood rows, all merged by Mon 23 Nov evening: A PVL-1m (gateway account), B S6n (native steer),
C GOAL-1a and GOAL-1b minimal (set, show, update, clear; atomic update), E Routines on the Node
(schedule or event, runs, pause and resume) with a portable import v0, and D D8-RT (one worktree
per Session), plus the local panel screens for Routines, runs, Sessions, agents, steer and goal.
Row F, A2b (a Routine fires into a chosen existing Session, D-287), was added by the owner on
23 Nov and follows as soon as it is green; the panel's Routines screen shows each Routine's
owning Agent and target.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

