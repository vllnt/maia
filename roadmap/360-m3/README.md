## M3: zero-downtime updates

Bar: a planned Node update never cuts a running turn (0 dropped Sessions per canary, DX-SHIP; background work may stop after 30 minutes with a note, ZU1b), a Desktop update never stops the Node or cuts a
running turn (DU), and a bad release rolls itself
back.

Planned next (D-416): an update applies without a restart wherever possible, in three tiers. ZU3a swaps the web UI as a versioned bundle, ZU3b hands the Node over to a new Node, and ZU3c relaunches the native shell, the only tier that needs a relaunch. Idle is one definition for all three tiers: the Node's update status read (D-410) plus what only the shell or the page knows.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

