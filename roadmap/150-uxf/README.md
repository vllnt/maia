## UXF: least effort for the person

Bar: a person reaches a running Session, answers what waits and keeps Maia up to date with the fewest manual steps. A friction audit of every manual step a person does in Maia (28 November 2026) found the steps below; each row removes one. No row removes a safety step: the Node still compares the revision, previews and confirms a consequential change and writes the receipt.

Each row names its lane in its text: main (CLI, Node, protocol, SDK), web (`apps/web`) or desktop (the `apps/desktop` shell and bridge). There is no desktop-only screen: the one UI is `apps/web` (D-381). The "today" part of a row was read in the code on main at 3df63719; nothing in this section was run.

Decisions taken with this section, each reversible: a full limit at a socket upgrade answers 429 `saturated`, and 400 stays for a malformed or unknown-ticket upgrade (D-417); an approval offers "for this Session" and one digest-bound batch confirmation only, with no per-Project allow rule yet (D-418); a background Node and the updater are on by default after one confirmation at install, each with an opt-out flag (D-419); the panel session renews while in use, the 12-hour idle limit stays and the hard limit is 7 days, configurable (D-420); `maia doctor` never runs a privileged command and prints the exact one (D-421); pairing shows a link and a terminal or panel QR code now, the phone camera later (D-422).

Quick wins, main lane:

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

Small follow-ups, main lane:

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

Larger items, one row per lane part:

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

Connection limits, from the browser suite's finding of 28 November:

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

Onboarding budget, which every later onboarding slice lowers:

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|

Held, not a row: signing and notarization of the Mac app wait for the owner (a paid developer account and its secrets, Q5).

