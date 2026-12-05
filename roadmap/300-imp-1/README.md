## IMP-1: Import from other apps

Bar: a person can move to Maia from the desktop chat apps and the session-manager app they already
use, in one documented command, without retyping history. The command accepts an official export
archive or a copy of a documented local data directory; a dry-run writes nothing and prints a
report. After a real import, session and message counts and content hashes match the source for
every importable item; a second import of the same source creates no duplicates; a rollback
restores the pre-import store digest; secret values are never written in plain text; anything not
imported is named in the report with a reason. D-246 records the owner's 19 November request.
IMP-1 is not in Goal v2.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

KPIs for the milestone exit: one documented command; 0 writes under dry-run; 100% of importable
sessions and messages verified by count and hash for all three sources; 0 duplicates on re-import;
rollback restores digest 1; 0 secret values in the store or the report; 100% of skips named with a
reason.

