## GOAL-1: In-place goal update

Bar: a person can set, show, update, clear and inspect the history of a Session's goal from the
CLI and the app UI, without a manual clear and reapply. This milestone extends X2b: the stored
goal remains the authority, and `goal.set`, `goal.show`, `goal.clear` and the seven states stay
there. `maia goal update` is one atomic command: it clears the active goal and applies the new
goal on the person's behalf, keeps the Session and its context and history, applies at the next
turn boundary, rolls the previous goal back if apply fails, and logs both steps as one
goal-change event. A diff preview is shown before apply. Goals have versioned history with
rollback to any earlier version. Editing works in the default editor, from a file or from stdin,
including append or replace of a named section. There is no length cap that forces an external
brief file; if a brief file is still given, its contents are attached automatically. The same
commands work on manager Sessions and their children, with a policy option to propagate an
update to sub-sessions. Built-in and user templates, and a separate library of saved goals, can
be listed, edited, linted, reused and synced across connected machines. D-248 records the
owner's 19 November request. GOAL-1 is not in Goal v2 Phase 1.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 5 of 5 verbs on CLI and app UI; update is one atomic clear-then-apply
command with rollback of a failed apply; 0 dropped context or history items and 0 Session restarts;
1 goal-change event per update; rollback to any earlier version; 6 built-in templates with lint
before apply; saved goals kept separate from templates, with confirmed use and inline `--set`;
sync across connected machines and 0 new hosted services.

