## SKL-1: Skills CLI and first-party skills

Bar: `maia skills` is the front-end for installing, listing, updating and removing skills. The
open skills CLI (`npx skills`) is the only install, update and list backend; Maia does not
invent a registry or a format (D-249). `maia skills install maia` installs the first-party
skills that teach agents the Maia CLI, SDK, goal command and config, generated from or checked
against the CLI reference so they never drift. An auto-update option (off, notify, auto) is set
per skill or globally. Skills can be shared across connected machines, with a sync option and
per-machine overrides; that path extends X1 and does not replace it. The same operations are
on the CLI and the app UI. SKL-1 is not in Goal v2 Phase 1.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 5 of 5 skills commands through the open skills CLI; 0 drift between
first-party Maia skills and the CLI reference; 3 of 3 auto-update modes; sync with per-machine
overrides and 0 silent overwrites, extending X1; 100% of operations on CLI and app UI; 0 new
registries or formats against a committed baseline of the skill files Maia owns today.

