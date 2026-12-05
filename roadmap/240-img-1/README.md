## IMG-1: Released Node image

Bar: a person or a host can run a released Node from one published image, with a health check, no
secrets in the image, and a documented one-command start. Every canary that ships an image publishes
its digest. IMG-1 is not in Goal v2; it may run in parallel with Phase 1. D-244 records that this
work (with REC-1, SLEEP-1 and the Later tracks below) comes from retired private planning pages,
which are no longer a source of truth.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: 1 published digest per canary; health ready within 30 s; 0 secrets in
the image; the documented start command passes the IMG-1c smoke on a clean Linux runner with no cached layers and an empty volume.

