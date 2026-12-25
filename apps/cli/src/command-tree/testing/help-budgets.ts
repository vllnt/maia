/**
 * One budget per help page, so a family grows without a new pin. `session
 * import` takes the `session` node's JSON page to 2,620 bytes; this review
 * sets 2,688 (2.625 KiB). `session move` takes it to 2,831 bytes; this review
 * sets 2,880 (2.8125 KiB). `session fork` (H1b) takes it to 2,995 bytes; this
 * review sets 3,008 (2.9375 KiB). `session switch` (H6-CLI) takes it to 3,162
 * bytes; this review sets 3,200 (3.125 KiB) (D-252). `session placement`
 * (N4) takes it to 3,247 bytes; this review sets 3,264 (3.1875 KiB) (D-272).
 * `session spawn` (A7) takes it to 3,445 bytes; this review sets 3,520
 * (3.4375 KiB) (D-317). `session setup apply` (D8-RT) takes it to 3,533
 * bytes; this review sets 3,584 (3.5 KiB) (decision in the pull request).
 * The `session command` group (X2a) on top of it takes it to 3,602 bytes;
 * this review sets 3,648 (3.5625 KiB) (decision in the pull request).
 * `session spawn-caps` (CAP) on top of those takes it to 3,669 bytes; this
 * review sets 3,712 (3.625 KiB) (D-320). `session git` (WT-a) on top of
 * main at f4fa35a9 takes it to 3,741 bytes; this review sets 3,776 (3.6875
 * KiB) (D-360). `session reconcile` (D-SPAWN) on top of main at 8fca959d
 * takes it to 3,892 bytes; this review sets 3,904 (3.8125 KiB) (D-361).
 * `session pause` (DRIFT, D-364) on top of main at fbdf9edb4 (#566, #568)
 * takes it to 4,041 bytes; this review sets 4,096 (4 KiB) (D-366,
 * 2026-11-27). The status of every node (HLS-1), which each of the page's
 * child groups now states, on top of main at 3df63719 takes it to 4,665
 * bytes; this review sets 4,672 (4.5625 KiB) (D-428). D-441 (2026-11-29,
 * one batch raise): on main at 42b974f0a (#697), where the page is still
 * 4,665 bytes, the queued #659 (+200) and COE-1b (+161) take it to 5,026;
 * #707, #660, #654 and #704 leave it unchanged. This review sets 5,056
 * (4.9375 KiB), and those pull requests carry no budget change. On
 * 2026-12-04 the `session pin` leaf takes the `session` page to 5,130
 * bytes; the budget becomes 5,184 (5.0625 KiB). `session search`
 * (THREAD-SEARCH) on top of it takes the page to 5,268 bytes; this review
 * sets 5,312 (5.1875 KiB). `session unarchive` (UNARCHIVE-1) takes it to
 * 5,418 bytes; the budget becomes 5,440 (5.3125 KiB).
 * `session browser` (BROWSER-1) takes it to 5,575 bytes; this review
 * sets 5,632 (5.5 KiB). `session set` (MODEL-3) takes it to 5,704 bytes;
 * the budget becomes 5,760 (5.625 KiB). The `session tools` group takes
 * it to 5,850 bytes; the budget becomes 5,888 (5.75 KiB). The
 * `session background` group (BACKGROUND-WORK) takes it to 5,987 bytes; the
 * budget becomes 6,016 (5.875 KiB). `session read`, `snooze` and `unsnooze`
 * and the list's `--snoozed` (SESSION-TRIAGE) take it to 6,367
 * bytes; the budget becomes 6,400 (6.25 KiB). `session ship` beside it
 * takes it to 6,519 bytes; the budget becomes 6,528 (6.375 KiB).
 */
export const ROOT_HELP_BUDGET_BYTES = 3200;
export const NODE_HELP_BUDGET_BYTES = 6528;
/**
 * `maia help --json`: every command, without typed arguments. The Agents and
 * Connection update commands together reach 65,888 bytes; this review sets 68 KiB.
 * One address space (D-175) and node register (D-176) reach 69,687 bytes;
 * this review sets 69 KiB. The grant and pool nodes (S2, D-147) reach 71,362
 * bytes with a nightly version; this review sets 70 KiB. `session wait` (MP1)
 * reaches 71,711 bytes; this review sets 71 KiB. `events read` (E8) reaches
 * 72,760 bytes with a nightly version; this review sets 72 KiB. `session list
 * --settled` and `session archive --summary` reach 73,732 bytes; this review
 * sets 73 KiB. With the webhooks commands (E12) the tree reaches 76,022 bytes;
 * this review sets 75 KiB. `session turn steer` (H1b) reaches 76,944 bytes;
 * this review sets 76 KiB. With the reach commands (N2) the tree reaches
 * 78,317 bytes; this review sets 77 KiB (D-239). The executors commands and
 * `session switch` (H6-CLI) reach 79,459 bytes; this review sets 78 KiB (D-252).
 * The pairing commands (N3) reach 81,170 bytes with the confirmation flags (D-255); this review sets 80 KiB (D-254).
 * The GitHub commands (PR1) reach 83,472 bytes with a nightly version; this review sets 82 KiB (D-274).
 * With the updater commands (U1-CLI) the tree reaches 84,731 bytes with a
 * nightly version; this review sets 83 KiB (D-266).
 * The goal commands (GOAL-1a, GOAL-1b) take it to 85,888 bytes with a nightly version;
 * this review sets 84 KiB (D-285).
 * With `panel open` (APP-2.3r) the tree reaches 86,327 bytes with a nightly
 * version; this review sets 85 KiB (D-284).
 * The routine trigger commands (B5) take it past 86 KiB (88,064 bytes) with a
 * nightly version, together with the Session fork, the turn attachments and the
 * update state of main; this review sets 87 KiB (D-276).
 * The routine runs and import commands (DF-E) take it to 88,881 bytes; the 87 KiB budget holds.
 * `session placement show` (N4) takes it to 89,336 bytes with a nightly
 * version; this review sets 88 KiB (D-272).
 * The inbox commands (IN1) on top of them reach 91,574 bytes with a nightly
 * version; this review sets 90 KiB (D-279).
 * The Project instructions commands (PRJ-1a) on top of them reach 92,459 bytes
 * with a nightly version; this review sets 91 KiB (D-293).
 * With the board task commands (BRD-1b) merged with those of DF-E the tree
 * reaches 92,821 bytes with a nightly version; this review sets 91 KiB
 * (decision in the pull request).
 * With `session placement show` (N4) merged in, the tree reaches 93,310 bytes
 * with a nightly version; this review sets 92 KiB (decision in the pull request).
 * With the board message commands (BRD-1m) merged with BRD-1b and DF-E the
 * tree reaches 94,203 bytes with a nightly version; this review sets 93 KiB
 * (decision in the pull request).
 * With the board task commands (BRD-1b) on top of the inbox and Project
 * instructions commands, the tree reaches 96,433 bytes with a nightly version;
 * this review sets 95 KiB (decision in the pull request).
 * With the board message commands (BRD-1m) merged with those of BRD-1b, the
 * inbox and the Project instructions, the tree reaches 97,834 bytes with a
 * nightly version; this review sets 96 KiB (decision in the pull request).
 * With the board tasks list scopes (BRD-1h) merged with the BRD-1m tip the tree
 * reaches 97,915 bytes with a nightly version and stays within 96 KiB.
 * With the board plan, assign, needs and promote forms (BRD-1c, BRD-1n) merged
 * with BRD-1m the tree reaches 95,858 bytes with a nightly version; this review
 * sets 94 KiB (decision in the pull request).
 * With those merged with the placement help of main (N4) the tree reaches
 * 96,366 bytes with a nightly version; this review sets 95 KiB (decision in
 * the pull request).
 * With those merged with the board message commands (BRD-1m at 05653135) and
 * the inbox and Project instructions commands of main, the tree reaches 99,489
 * bytes with a nightly version; this review sets 98 KiB (decision in the pull
 * request).
 * With those merged with the board tasks list scopes (BRD-1h) of main at
 * 2fde80ac, the tree reaches 99,570 bytes with a nightly version and stays
 * within 98 KiB.
 * The Project knowledge commands (PRJ-1b) on top of main at bc08eeb2 reach
 * 100,939 bytes with a nightly version; this review sets 99 KiB (decision in
 * the pull request).
 * The `skills sync` commands (X1) on top of those reach 102,264 bytes with a
 * nightly version; this review sets 100 KiB (decision in the pull request).
 * The update check and policy commands (WU3-1) on top of main at c025c572 reach
 * 103,288 bytes with a nightly version; this review sets 101 KiB (decision in
 * the pull request).
 * With `session spawn` (A7) merged with those on main at b5aecd3d (WU3-1,
 * #516), the tree reaches 103,925 bytes with a nightly version; this review
 * sets 102 KiB (D-317).
 * The update apply command (WU3-2) merged with A7 reaches 104,295 bytes with a
 * nightly version, which still fits 102 KiB.
 * The secret set leaf (SEC, D-314) on top of those, with main at c579f6e5,
 * reaches 104,771 bytes with a nightly version; this review sets 103 KiB
 * (decision in the pull request).
 * `session setup apply` (D8-RT) on top of main at a1832fe7 reaches 105,262
 * bytes with a nightly version and stays within 103 KiB.
 * The `principal` commands (B3) on top of those, with main at 9ec3c9f3, reach
 * 106,419 bytes with a nightly version; this review sets 104 KiB (decision in
 * the pull request).
 * The Session command commands (X2a) on top of those, with main at 1321322b
 * (B3, #523), reach 107,309 bytes with a nightly version; this review sets
 * 105 KiB (decision in the pull request).
 * The spawn caps show and set leaves (CAP) on top of those, with main at
 * 7fe5efd1 (X2a, #537), reach 108,231 bytes with a nightly version; this
 * review sets 106 KiB (D-320).
 * The goal mark and transition leaves (X2b) on top of those, with main at
 * 0ee850b9 (A6b, #548, and CAP resume, #550), reach 108,988 bytes with a
 * nightly version; this review sets 107 KiB (D-334).
 * The session git status, workspace branches list and workspace code-host
 * show leaves (WT-a) on top of main at f4fa35a9 reach 110,273 bytes with a
 * nightly version; this review sets 108 KiB (D-360).
 * The session pause leaf (DRIFT, D-364) on top of main at fbdf9edb4 (DRIFT
 * slice 2b, #566, and D-SPAWN slice 2, #568) reaches 110,985 bytes with a
 * nightly version; this review sets 109 KiB (D-366, 2026-11-27).
 * D-413 (2026-11-28, ROUTINE-EDIT): merged with main at df6eece9f (#627),
 * the routine update and move leaves reach 112,301 bytes with a nightly
 * version; this review sets 110 KiB.
 * The status of every node (HLS-1), which each of the 99 groups now states,
 * on top of main at a5ede46f (ROUTINE-EDIT, #635) reaches 116,702 bytes with
 * a nightly version; this review sets 114 KiB (D-428).
 * D-410 (2026-11-29, node.update.status): merged with main at cf07f4855
 * (UXF-3, #647), the `node update status` leaf reaches 116,890 bytes with a
 * nightly version (+269 over main's 116,621 measured at cf07f4855, which left
 * 115 under 114 KiB); this review sets 115 KiB.
 * D-441 (2026-11-29, one batch raise): main at 42b974f0a (#697) reaches
 * 116,928 bytes with a nightly version; the queued #659 (+755), COE-1b
 * (+440) and #654 (+500) take it to 118,623 (#707, #660 and #704 add none);
 * this review sets 116 KiB, and those pull requests carry no budget change.
 * 30 Nov: +1 KiB for H5's four maia-agent leaves (+1,182 B); main was at
 * 117,953 B after #659.
 * 30 Nov: +1 KiB for H5 slice 2's pi leaves (tree help 120,153 B).
 * 1 Dec: +1 KiB for H4 slice 2's antigravity leaves (tree help 121,315 B).
 * 1 Dec: +1 KiB for H4 slice 3's grok-cli leaves (tree help 122,445 B).
 * 2 Dec: +1 KiB for UXF-8-r1's `session defaults` leaf (tree help 123,291 B).
 * 2 Dec: UXF-11-r1's `node start` leaf fits the same 121 KiB (tree help 123,513 B).
 * 2 Dec: +2 KiB for DLV-1's four `session turn queue` leaves, above the
 * +1 KiB per slice of D-460: DLV-1 adds 1,462 B with its summaries and
 * examples already cut, taking tree help from 123,513 B to 124,975 B, 47 B
 * past 122 KiB; fitting it would take dropping a leaf.
 * 4 Dec: +1 KiB for the `connection install` and `connection update` leaves
 * (tree help 126,147 B).
 * 4 Dec: +1 KiB for the three `workspace code-host` access, pull request and
 * issue leaves (PROJECT-GH; tree help 127,847 B).
 * 5 Dec: +1 KiB for the `session pin` leaf (tree help 128,167 B).
 * 5 Dec: the `pr unlink` leaf and the address `pr link` takes fit within it
 * (tree help 128,493 B).
 * 5 Dec: +1 KiB for the `session unarchive` leaf on top of `pr unlink`
 * (tree help 129,196 B).
 * 5 Dec: +2 KiB for BROWSER-1's six `session browser` leaves (tree help
 * 131,607 B).
 * 5 Dec: +1 KiB for the `session set` leaf (MODEL-3; tree help 132,473 B).
 * 5 Dec: +1 KiB for the `node pair remove` leaf and the `--name` form of
 * `node pair redeem` (FED-1; tree help 132,333 B).
 * 5 Dec: MODEL-3 and FED-1 together fit within it (tree help 132,720 B).
 * 5 Dec: +1 KiB for the three `project page` read leaves (PROJECT-PAGES
 * P5; tree help 133,939 B).
 * 5 Dec: +1 KiB for those leaves on top of MIG-1c and MIG-1d's `migrate`
 * leaves (tree help 134,867 B).
 * 5 Dec: +1 KiB for the `source-control` group and its `status` leaf
 * (SOURCE-CONTROL; tree help 135,342 B).
 * 6 Dec: +1 KiB for the five `project page` write leaves (KNOWLEDGE K1;
 * tree help 137,130 B).
 * 6 Dec: +1 KiB for the `connection login complete` leaf and the pasted-code
 * start (tree help 137,583 B).
 * 6 Dec: +2 KiB for the `mcp server` group's three leaves and the
 * `--tools` and `--mcp` options of `session create` and `agents create`
 * and `revise`, beside those leaves (CONNECTORS).
 * 7 Dec: KNOWLEDGE K2's `goal list` leaf and `--in-project` list scope fit
 * within it beside CONNECTORS (tree help 139,532 B).
 * 7 Dec: +1 KiB for the `editor` group and its `list` and `open` leaves
 * (WORKBENCH E1) beside #302 (tree help 140,748 B).
 * 8 Dec: +1 KiB for the `session tools show` and `set` leaves beside #315
 * and #317 (tree help 141,665 B).
 * 8 Dec: +2 KiB for the `trigger` group's `create`, `list`, `show` and
 * `cancel` leaves (SESSION-TRIGGERS D; tree help 143,491 B).
 * 8 Dec: +1 KiB for `project link`, `project unlink` and the `project
 * links` group (PROJECT-LINKS) beside SESSION-TRIGGERS D (tree help
 * 144,954 B).
 * 8 Dec: +1 KiB for the `node snapshot` group and its `create` and
 * `restore --preview` leaves (REC-1a) beside PROJECT-LINKS (tree help
 * 145,772 B).
 * 8 Dec: +1 KiB for the `session background list` and `stop` leaves beside
 * REC-1a (BACKGROUND-WORK; tree help 146,705 B).
 * 8 Dec: +1 KiB for the `session read`, `snooze` and `unsnooze` leaves and
 * the list's `--snoozed` (SESSION-TRIAGE; tree help 147,583 B).
 * 9 Dec: +1 KiB for the `pr checks` group's `log read` and `rerun` leaves
 * beside SESSION-TRIAGE (CI-CHECKS; tree help 148,591 B).
 * 9 Dec: +1 KiB for the `session ship` and `pr merge` leaves beside
 * CI-CHECKS (SHIP-PR; tree help 149,596 B).
 * 10 Dec: +1 KiB for the `board tasks update` leaf and the create and assign
 * options `--priority`, `--triage` and `--person` (TASK-MODEL-1; tree help
 * 151,158 B).
 * 10 Dec: +1 KiB for the `board tasks delegate` leaf (TASK-FLOW-1; tree
 * help 151,631 B).
 * 16 Dec: +2 KiB for the `session browser preview` group's `start` and
 * `stop` leaves (sess.visualverify): main measures 152,110 B, this change
 * 152,935 B, and 153,886 B with the `session checkpoint` group (#561).
 */
export const TREE_HELP_BUDGET_BYTES = 151 * 1024;
