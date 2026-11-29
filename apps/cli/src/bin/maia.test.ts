import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolveCommand } from "../cli/index.js";
import { CliArgumentError, parseArguments } from "../command-line/index.js";
import {
  commandTree,
  createHelpTree,
  findNode,
} from "../command-tree/index.js";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const GUIDANCE_ROOT = fileURLToPath(new URL("../../guidance", import.meta.url));
const FIXTURE_ROOT = fileURLToPath(
  new URL("../../../../scripts/fixtures/maia-core-skills", import.meta.url),
);
const CLI_BIN_PATH = fileURLToPath(
  new URL("../../dist/bin/maia.mjs", import.meta.url),
);
const PACKAGE_MANIFEST_PATH = fileURLToPath(
  new URL("../../package.json", import.meta.url),
);
const CLI_PAYLOAD_SIZES_PATH = fileURLToPath(
  new URL("../../dist/bin/maia.payload.meta.json", import.meta.url),
);
const CLI_METAFILE_PATH = fileURLToPath(
  new URL("../../dist/bin/maia.meta.json", import.meta.url),
);

const SKILL_COPIES = [
  {
    bundle: "maia-cli",
    digest: "b49289f65271670b75826b196e3caf3dd3bb6e0f2e611443a67ea7600edc5813",
  },
  {
    bundle: "maia-node",
    digest: "dc0d1f3e3f9194ee1f3fab4202be45fd8f7a1ff02b8f0f1e9e66c49f16d5e20e",
  },
  {
    bundle: "maia-orchestration",
    digest: "007373970f8dd09b0c3df427d5a3f8bc5fb954b23e43feb19c8752443b1a0f04",
  },
  {
    bundle: "maia-sessions",
    digest: "62ed06fc563e98b8b11e11a25675598b1f0be2f0a4bb7424d4bd77bb1a1d5345",
  },
] as const;
// The HPS0 contract fixtures cover these bundles; the others pin a digest here.
const HPS0_BUNDLES = new Set(["maia-cli", "maia-orchestration"]);
const MAX_SKILL_BYTES = 64 * 1024;
const MAX_GUIDANCE_BYTES = 256 * 1024;
// CI budgets pack growth per pull request against main (the metrics catalog)
// and this file keeps no running total. A rolling budget alone allows
// unlimited growth across pull requests, so the pack also keeps a fixed
// envelope, like the standalone ceiling below. A raise names its decision in
// the decision log.
// D-240: the steer and fork leaves (P1-2 H1b) need 514 KiB (525,663 bytes measured).
// D-239: the reach leaves (P1-9 N2) need 517 KiB (528,438 bytes measured with H1b).
// D-241: the protocol executor-id scope (P1-3 H2) needs 518 KiB (529,557 bytes measured).
// D-252: the executors and Session switch leaves (P1-6 H6-CLI) need 522 KiB (534,318 bytes measured).
// D-253: the deprecated option spellings (CLI-1a) need 523 KiB (534,766 bytes measured).
// D-254: the pairing leaves (P1-10 N3) need 528 KiB (540,273 bytes measured).
// D-256: the config.toml log level (CFG-1f) needs 529 KiB (540,890 bytes measured with N3).
// D-267: the two-phase steer (S6) needs 530 KiB (542,205 bytes measured with CFG-1f).
// D-274: the GitHub leaves (P1-33 PR1) need 535 KiB (547,300 bytes measured with S6).
// D-273: the fleet stream (P1-12 N5) needs 536 KiB (547,959 bytes measured with PR1).
// D-266: the updater leaves (P1-42 U1-CLI) need 540 KiB (552,264 bytes measured with N5).
// D-271: the staged move and its declarations (P1-17 S1-SAFE) need 541 KiB (553,736 bytes measured with main).
// D-285: the goal leaves (GOAL-1a, GOAL-1b) need 546 KiB (558,231 bytes measured with S1-SAFE).
// D-284: the panel leaf (APP-2.3r) needs 548 KiB (561,076 bytes measured with GOAL-1a/1b).
// D-281: the gateway key by environment reference (PVL-1m) needs 549 KiB (562,069 bytes measured with H6-CLI).
// D-290: bundling the config reader (the managed-install fix) needs 556 KiB (568,535 bytes measured with PVL-1m).
// D-291: the update state in `node list` (U1-LIST) needs 558 KiB (570,392 bytes measured with S7).
// D-262: the turn attachment leaves (S8) need 561 KiB (573,763 bytes measured with D-291).
// D-275: the skills sync protocol scope (X1, slice 1) needs 562 KiB (574,667 bytes measured with S8).
// D-276: the routine trigger leaves (B5) need 567 KiB (580,110 bytes: main's 574,667 plus the +5,434 of this change; the CI size run is the exact check).
// DF-E: the routine runs and import leaves need 578 KiB (591,849 bytes measured with D-276).
// D-286: the Session branch option (DF row D) needs 579 KiB (592,551 bytes measured with DF-E).
// D-295: the panel --origin option (D-294) needs 580 KiB (593,018 bytes measured by CI with D-286).
// D-272: the placement leaf (P1-11 N4) needs 582 KiB (595,206 bytes measured with D-295).
// D-263: the registry's descriptors (P1-24 B2) need 583 KiB (596,551 bytes measured with the placement leaf).
// D-279: the person inbox (IN1) needs 587 KiB (600,198 bytes measured with the Session parent filter).
// PRJ-1a: the Project instructions leaves need 590 KiB (604,102 bytes measured with IN1).
// BRD-1b: the board task leaves need 589 KiB (601,658 bytes measured with D-295, plus 500 for the CI run; +8,640 over main's recorded 593,018).
// BRD-1b: with the placement leaf of main the board task leaves need 591 KiB (604,467 bytes measured, plus 500 for the CI run).
// BRD-1b: with the registry's descriptors of main (P1-24 B2) the board task leaves need 593 KiB (605,935 bytes measured, plus 500 for the CI run; +9,384 over main's recorded 596,551).
// BRD-1b: with the inbox and Project instructions leaves of main the board task leaves need 601 KiB (614,182 bytes measured, plus 500 for the CI run; +10,080 over main's recorded 604,102).
// BRD-1m: the board post, reply, read and show leaves need 593 KiB (606,017 bytes measured with BRD-1b, plus 500 for the CI run; +4,359 over BRD-1b's recorded 601,658).
// BRD-1m: with the placement leaf of main the board message leaves need 595 KiB (608,528 bytes measured, plus 500 for the CI run).
// BRD-1c: the board plan leaf and task needs need 597 KiB (610,774 bytes measured with BRD-1m's tip, together with BRD-1n; plus 500 for the CI run; +4,757 over BRD-1m's recorded 606,017).
// BRD-1n: the board assign and needs leaves and the thread promote share that measurement and ceiling.
// BRD-1c: the board plan and needs help examples need 598 KiB (610,954 bytes measured, plus 500 for the CI run; +180 over the 610,774 above).
// BRD-1c: merged with BRD-1m's tip and the placement leaf of main, the board plan, assign and needs leaves and the thread promote need 599 KiB (612,535 bytes measured, plus 500 for the CI run).
// BRD-1h: the held-task views of session list and show and the board tasks list scopes need 594 KiB (607,697 bytes measured with BRD-1m, plus 500 for the CI run; +1,680 over BRD-1m's recorded 606,017).
// BRD-1h: merged with BRD-1m's tip and the placement leaf of main, the held-task views and the board tasks list scopes need 596 KiB (609,670 bytes measured, plus 500 for the CI run).
// BRD-1m: with the registry's descriptors of main (P1-24 B2) the board message leaves need 597 KiB (610,016 bytes measured, plus 500 for the CI run; +4,081 over BRD-1b's recorded 605,935).
// BRD-1h: merged with BRD-1m at 9c52c157 (BRD-1b and main bd08e4a2 with B2, #369), the held-task views and the board tasks list scopes need 598 KiB (611,145 bytes measured, plus 500 for the CI run; +1,129 over BRD-1m's recorded 610,016).
// BRD-1m: with the inbox and Project instructions leaves of main the board message leaves need 604 KiB (617,046 bytes measured, plus 500 for the CI run; +2,864 over BRD-1b's recorded 614,182).
// BRD-1c: merged with BRD-1m at 05653135 (BRD-1b and main 23d8aca8 with the inbox and Project instructions leaves), the board plan, assign and needs leaves and the thread promote need 608 KiB (621,405 bytes measured, plus 500 for the CI run; +4,359 over the 617,046 above).
// BRD-1h: merged with BRD-1m at 05653135 (BRD-1b squashed as #438, with the inbox and Project instructions leaves of main), the held-task views and the board tasks list scopes need 605 KiB (618,071 bytes measured, plus 500 for the CI run; +1,025 over BRD-1m's recorded 617,046).
// BRD-1c: merged with main at 2fde80ac (BRD-1h and BRD-1o, #485), the board plan, assign and needs leaves, the thread promote and the held-task views need 609 KiB (622,792 bytes measured, plus 500 for the CI run; +4,721 over main's recorded 618,071).
// PRJ-1b: merged with main at bc08eeb2 (BRD-1c, BRD-1n, #486), the Project knowledge leaves (list, add, rm) need 617 KiB (631,167 bytes measured, plus 500 for the CI run; +8,375 over main's recorded 622,792).
// X1: merged with main at c23728ba (PRJ-1b, #488), the skills sync show, apply and rollback leaves need 626 KiB (639,568 bytes measured, plus 500 for the CI run; +8,246 over main's 631,322 measured at c23728ba).
// WU3-1: merged with main at c025c572 (B1, #494, and A6, #505), the update check and policy leaves still fit 626 KiB (638,567 bytes measured, plus 500 for the CI run).
// D-317: merged with main at b5aecd3d (WU3-1, #516), the session spawn leaf and `session stop --children` (A7) need 630 KiB (643,898 bytes measured, plus 500 for the CI run; +5,331 over WU3-1's recorded 638,567).
// WU3-2: merged with A7 (#504, D-317), the update apply leaf needs 631 KiB (645,063 bytes measured, plus 500 for the CI run; +1,165 over the 643,898 A7 measured).
// WU3-4: with A7 (#504) and WU3-2 on main, the Web line of the update check still fits 631 KiB (645,136 bytes measured, plus 500 for the CI run; +73 over the 645,063 WU3-2 measured).
// SEC: merged with main at c579f6e5 (WU3-4, #527), the secret set leaf, the secret protocol schemas and the worker tool need 635 KiB (649,177 bytes measured, plus 500 for the CI run; +4,041 over WU3-4's recorded 645,136; D-314).
// D8-RT: merged with main at a1832fe7 (SEC, #518, v102), the session setup apply leaf needs 636 KiB (650,382 bytes measured, plus 500 for the CI run; +1,205 over SEC's recorded 649,177).
// B3: merged with main at 9ec3c9f3 (D8-RT, #493, v103), the principal add, list and revoke leaves need 638 KiB (652,751 bytes measured, plus 500 for the CI run; +2,369 over D8-RT's recorded 650,382).
// X2a: merged with main at 1321322b (B3, #523), the Session command leaves and their protocol scope need 641 KiB (654,872 bytes measured, plus 500 for the CI run; +2,121 over B3's recorded 652,751).
// D-320: merged with main at 7fe5efd1 (X2a, #537), the spawn caps show and set leaves and the parent standing a spawn reads on every Node, with the sessions Skill note (CAP) need 644 KiB (658,650 bytes measured, plus 500 for the CI run; +3,778 over X2a's recorded 654,872).
// B4: merged with main at eaee57dd (CAP, #541, v105), the confirmation of a bot's proposal in `maia inbox` and its protocol schemas need 646 KiB (660,842 bytes measured, plus 500 for the CI run; +2,192 over CAP's recorded 658,650).
// CAP resume (D-336): merged with main at c8732ef5 (AUTH, #549), a resumed child's parent claim, read on every Node, needs 647 KiB (661,930 bytes measured, plus 500 for the CI run; +1,088 over B4's recorded 660,842, which includes #545, #547, #548 and #549).
// X2b: merged with main at 0ee850b9 (A6b, #548, v107, and CAP resume, #550), the goal mark and transition leaves, the definition of done and the budget need 651 KiB (665,156 bytes measured, plus 500 for the CI run; +3,226 over CAP resume's recorded 661,930; D-334).
// WT-a: merged with main at db5d79d2 (DRIFT, #556, and ORCH-CTX, #557), the session git status, workspace branches list and workspace code-host show leaves and their protocol schemas need 654 KiB (668,709 bytes measured, plus 500 for the CI run; +3,553 over X2b's recorded 665,156, which includes #552 to #557; the step over 653 KiB is main's growth (#556, #557, #559) under an unchanged WT-a delta; D-360).
// D-SPAWN: merged with main at 8fca959d (WT-a, #558), the session reconcile leaf, child supervision in the SDK and the child record schemas need 657 KiB (671,840 bytes measured, plus 500 for the CI run; +3,131 over WT-a's recorded 668,709; D-361).
// D-366 (2026-11-27, for D-364): merged with main at fbdf9edb4 (DRIFT slice 2b, #566, and D-SPAWN slice 2, #568), the session pause leaf and the pause schemas the CLI pack carries need 658 KiB (673,208 bytes measured, the same in the CI run; +1,368 over D-SPAWN's recorded 671,840).
// D-377 (2026-11-27, D-SPAWN slice 4): merged with main at cc06a6d76 (#577), the SDK's one resume path and the coordinator's resume routed through it need 659 KiB (673,925 bytes measured; +404 over main's 673,521 measured at cc06a6d76, which left 271 under 658 KiB).
// D-403 (2026-11-28, PLACEMENT-LIMIT): merged with main at a9edf2bd (#611), the limit column of `session placement show` and the refusal schema the CLI bundles need 660 KiB (675,498 bytes measured; +741 over main's 674,757 measured at a9edf2bd, which left 59 under 659 KiB).
// D-407 (2026-11-28, D-SPAWN P1-21): merged with main at 556ffc96 (#620), the refusal that names `session reconcile`, the line of a refused pass and the resume claim handed over by identity need 661 KiB (675,848 bytes measured; +350 over main's 675,498 measured at 959274b0, which left 342 under 660 KiB).
// D-413 (2026-11-28, ROUTINE-EDIT): merged with main at a8485839c (#634, after #632), the routine update and move leaves and the schemas the CLI bundles need 665 KiB (680,208 bytes measured; +3,652 over main's 676,556 measured at a8485839c, which left 308 under 661 KiB).
// D-427 (2026-11-28, MIT licence): merged with main at 2d46d5a4d (#640, after #635), the `LICENSE` the pack now carries (1,062 bytes unpacked) and the licence field need 666 KiB (681,116 bytes measured in CI; +717 over the 680,399 the CI run of 2d46d5a4d read, which left 561 under 665 KiB).
// UXF-1a (2026-11-28): merged with main at f46770527 (#650, after #646), the revision `session start` and `session turn send` read without `--expected-revision`, the message after a revision that moved, the reader the goal commands share with them and the sessions Skill note need 667 KiB (682,129 bytes measured; +1,013 over the 681,116 the CI run of #646 read, which left 868 under 666 KiB. Of the two pull requests that land beside this one without editing the ceiling, #645 adds 0 bytes here and #643 changes the CLI README; 879 bytes stay under 667 KiB for it).
// UXF-3 (2026-11-28): merged with main at 6ef01e7ac (UXF-5, #651), the reason and the one command that each local discovery failure prints need 668 KiB (683,327 bytes measured; +996 over the 682,331 this build host measured at 6ef01e7ac, which left 677 under 667 KiB; 705 bytes stay under 668 KiB. On fbbd0e5c6 (#644) the same change measured 683,115, +728. #656 lands beside this one without editing the ceiling; this figure does not subtract its measure).
// SEC-12 (2026-11-29): merged with main at 8699e1a46 (D-410, #655), the open handle, the owner check and the cleanup rule of the pairing redemption the CLI bundles need 669 KiB (684,246 bytes measured; +237 over main's 684,009 measured at 8699e1a46, which left 23 under 668 KiB; 810 bytes stay under 669 KiB).
// D-424 (2026-11-29, HLS-2): merged with main at 68f764706 (SEC-12, #679), setup from a file (`maia setup --config`: the file's schema, reader, plan and digest) and the hint of the shared `--json` refusal need 672 KiB (687,815 bytes measured; +3,569 over the 684,246 this build host measured at 68f764706, which left 810 under 669 KiB; 313 bytes stay under 672 KiB).
const PACKED_CEILING_BYTES = 672 * 1024;
// D-208: E12 outbound webhooks CLI leaves (+~41 KB dist); next raise needs its own decision.
// D-252: the executors and Session switch leaves (P1-6 H6-CLI) need 1603 KiB (1,640,556 bytes measured).
// D-253: the deprecated option spellings (CLI-1a) need 1604 KiB (1,641,743 bytes measured).
// D-255: the confirmation flags on every two-phase leaf (CLI-1b) need 1605 KiB (1,642,838 bytes measured).
// D-254: the pairing leaves (P1-10 N3) need 1622 KiB (1,660,454 bytes measured).
// D-256: the config.toml log level (CFG-1f) needs 1624 KiB (1,662,427 bytes measured with N3).
// D-267: the two-phase steer (S6) needs 1628 KiB (1,666,167 bytes measured with CFG-1f).
// D-274: the GitHub leaves (P1-33 PR1) need 1656 KiB (1,694,944 bytes measured with S6).
// D-273: the fleet stream (P1-12 N5) needs 1657 KiB (1,696,346 bytes measured with PR1).
// D-266: the updater leaves (P1-42 U1-CLI) need 1673 KiB (1,712,258 bytes measured with N5).
// D-271: the staged move and its declarations (P1-17 S1-SAFE) need 1676 KiB (1,716,106 bytes measured with main).
// D-285: the goal leaves (GOAL-1a, GOAL-1b) need 1696 KiB (1,735,474 bytes measured with S1-SAFE).
// D-284: the panel leaf (APP-2.3r) needs 1706 KiB (1,746,117 bytes measured with GOAL-1a/1b).
// D-269: the usage readings (P1-6 H6-CLI) need 1707 KiB (1,747,022 bytes measured with APP-2.3r).
// D-281: the gateway key by environment reference (PVL-1m) needs 1709 KiB (1,749,686 bytes measured with H6-CLI).
// D-290: bundling the config reader (the managed-install fix) needs 1718 KiB (1,758,869 bytes measured with PVL-1m).
// D-270: the two-phase Session fork (P1-14 S7) needs 1720 KiB (1,761,069 bytes measured with D-290).
// D-291: the update state in `node list` (U1-LIST) needs 1727 KiB (1,767,956 bytes measured with S7).
// D-262: the turn attachment leaves (S8) need 1737 KiB (1,778,580 bytes measured with D-291).
// D-275: the skills sync protocol scope (X1, slice 1) needs 1739 KiB (1,779,965 bytes measured with S8).
// D-276: the routine trigger leaves (B5) need 1762 KiB (1,804,005 bytes: main's 1,779,965 plus the +24,040 of this change; the CI size run is the exact check).
// DF-E: the routine runs and import leaves need 1796 KiB (1,838,518 bytes measured with D-276).
// D-286: the Session branch option (DF row D) needs 1798 KiB (1,840,198 bytes measured with DF-E).
// D-295: the panel --origin option (D-294) needs 1799 KiB (1,841,549 bytes measured with D-286).
// D-272: the placement leaf (P1-11 N4) needs 1804 KiB (1,846,850 bytes measured with D-295).
// D-263: the registry's descriptors (P1-24 B2) need 1806 KiB (1,848,750 bytes measured with the placement leaf).
// D-279: the person inbox (IN1) needs 1830 KiB (1,873,217 bytes measured with the Session parent filter).
// PRJ-1a: the Project instructions leaves need 1846 KiB (1,889,813 bytes measured with IN1).
// BRD-1b: the board task leaves, with the claim token read from standard input, need 1832 KiB (1,874,771 bytes measured with D-295, plus 450 for the CI run; +33,222 over main's recorded 1,841,549).
// BRD-1b: one revision message and the path-form claim check need 1833 KiB (1,876,253 bytes measured with BRD-1b; CI packs about 450 bytes more).
// BRD-1b: with the placement leaf of main the board task leaves need 1838 KiB (1,881,114 bytes measured, plus 450 for the CI run).
// BRD-1b: with the registry's descriptors of main (P1-24 B2) the board task leaves need 1840 KiB (1,882,722 bytes measured, plus 450 for the CI run; +33,972 over main's recorded 1,848,750).
// BRD-1b: with the inbox and Project instructions leaves of main the board task leaves need 1880 KiB (1,923,960 bytes measured, plus 450 for the CI run; +34,147 over main's recorded 1,889,813).
// BRD-1m: the board post, reply, read and show leaves need 1845 KiB (1,888,354 bytes measured with BRD-1b, plus 450 for the CI run; +13,583 over BRD-1b's recorded 1,874,771).
// BRD-1m: the board leaves' help examples, merged with BRD-1b's, need 1846 KiB (1,889,645 bytes measured, plus 450 for the CI run; +14,347 over BRD-1b's recorded 1,875,298).
// BRD-1m: with the placement leaf of main the board message leaves need 1851 KiB (1,894,885 bytes measured, plus 450 for the CI run).
// BRD-1c: the board plan leaf, task needs and plan bounds need 1860 KiB (1,903,540 bytes measured with BRD-1m's tip, together with BRD-1n; plus 450 for the CI run; +13,895 over BRD-1m's recorded 1,889,645).
// BRD-1n: the board assign and needs leaves and the thread promote share that measurement and ceiling.
// BRD-1c: merged with BRD-1m's tip and the placement leaf of main, the board plan, assign and needs leaves and the thread promote need 1865 KiB (1,908,762 bytes measured, plus 450 for the CI run).
// BRD-1h: the held-task views of session list and show and the board tasks list scopes need 1849 KiB (1,892,637 bytes measured with BRD-1m, plus 450 for the CI run; +2,992 over BRD-1m's recorded 1,889,645).
// BRD-1h: merged with BRD-1m's tip and the placement leaf of main, the held-task views and the board tasks list scopes need 1854 KiB (1,897,822 bytes measured, plus 450 for the CI run).
// BRD-1m: with the registry's descriptors of main (P1-24 B2) the board message leaves need 1853 KiB (1,896,693 bytes measured, plus 450 for the CI run; +13,971 over BRD-1b's recorded 1,882,722).
// BRD-1h: merged with BRD-1m at 9c52c157 (BRD-1b and main bd08e4a2 with B2, #369), the held-task views and the board tasks list scopes need 1856 KiB (1,899,698 bytes measured, plus 450 for the CI run; +3,005 over BRD-1m's recorded 1,896,693).
// BRD-1m: with the inbox and Project instructions leaves of main the board message leaves need 1893 KiB (1,937,599 bytes measured, plus 450 for the CI run; +13,639 over BRD-1b's recorded 1,923,960).
// BRD-1c: merged with BRD-1m at 05653135 (BRD-1b and main 23d8aca8 with the inbox and Project instructions leaves), the board plan, assign and needs leaves and the thread promote need 1907 KiB (1,952,088 bytes measured, plus 450 for the CI run; +14,489 over the 1,937,599 above).
// BRD-1h: merged with BRD-1m at 05653135 (BRD-1b squashed as #438, with the inbox and Project instructions leaves of main), the held-task views and the board tasks list scopes need 1896 KiB (1,940,796 bytes measured, plus 450 for the CI run; +3,197 over BRD-1m's recorded 1,937,599).
// BRD-1c: merged with main at 2fde80ac (BRD-1h and BRD-1o, #485), the board plan, assign and needs leaves, the thread promote and the held-task views need 1910 KiB (1,955,201 bytes measured, plus 450 for the CI run; +14,405 over main's recorded 1,940,796).
// PRJ-1b: merged with main at bc08eeb2 (BRD-1c, BRD-1n, #486), the Project knowledge leaves (list, add, rm) need 1944 KiB (1,989,202 bytes measured, plus 450 for the CI run; +34,001 over main's recorded 1,955,201).
// X1: merged with main at c23728ba (PRJ-1b, #488), the skills sync show, apply and rollback leaves need 1971 KiB (2,017,527 bytes measured, plus 450 for the CI run; +27,871 over main's 1,989,656 measured at c23728ba).
// A6: merged with main at 780628cb (X1 slice 2, #514), the once and interval schedule kinds in the protocol and the routine text need 1973 KiB (2,019,259 bytes measured, plus 450 for the CI run; +1,732 over X1's recorded 2,017,527).
// WU3-1: merged with main at c025c572 (B1, #494, and A6, #505), the update check and policy leaves still fit 1973 KiB (2,011,090 bytes measured, plus 450 for the CI run).
// D-317: merged with main at b5aecd3d (WU3-1, #516), the session spawn leaf and `session stop --children` (A7) need 1979 KiB (2,025,869 bytes measured, plus 450 for the CI run; +14,779 over WU3-1's recorded 2,011,090).
// WU3-2: merged with A7 (#504, D-317), the update apply leaf needs 1984 KiB (2,030,922 bytes measured, plus 450 for the CI run; +5,053 over the 2,025,869 A7 measured).
// WU3-4: with A7 (#504) and WU3-2 on main, the Web line of the update check needs 1985 KiB (2,031,409 bytes measured, plus 450 for the CI run; +487 over the 2,030,922 WU3-2 measured).
// SEC: merged with main at c579f6e5 (WU3-4, #527), the secret set leaf, the secret protocol schemas and the worker tool need 1998 KiB (2,045,079 bytes measured, plus 450 for the CI run; +13,670 over WU3-4's recorded 2,031,409; D-314).
// D8-RT: merged with main at a1832fe7 (SEC, #518, v102), the session setup apply leaf needs 2003 KiB (2,049,837 bytes measured, plus 450 for the CI run; +4,758 over SEC's recorded 2,045,079).
// B3: merged with main at 9ec3c9f3 (D8-RT, #493, v103), the principal add, list and revoke leaves need 2015 KiB (2,062,562 bytes measured, plus 450 for the CI run; +12,725 over D8-RT's recorded 2,049,837).
// X2a: merged with main at 1321322b (B3, #523), the Session command leaves and their protocol scope need 2023 KiB (2,070,891 bytes measured, plus 450 for the CI run; +8,329 over B3's recorded 2,062,562).
// D-320: merged with main at 7fe5efd1 (X2a, #537), the spawn caps show and set leaves and the parent standing a spawn reads on every Node, with the sessions Skill note (CAP) need 2035 KiB (2,082,850 bytes measured, plus 450 for the CI run; +11,959 over X2a's recorded 2,070,891).
// B4: merged with main at eaee57dd (CAP, #541, v105), the confirmation of a bot's proposal in `maia inbox` and its protocol schemas need 2046 KiB (2,093,910 bytes measured, plus 450 for the CI run; +11,060 over CAP's recorded 2,082,850).
// A6b: merged with main at b3095f7e (CAP, #547), the routine precheck in the protocol schemas and the routine text need 2049 KiB (2,097,305 bytes measured, the same in the CI run; +2,486 over main's 2,094,819 measured at b3095f7e).
// CAP resume (D-336): merged with main at c8732ef5 (AUTH, #549), a resumed child's parent claim, read on every Node, needs 2051 KiB (2,098,860 bytes measured, plus 450 for the CI run; +1,555 over A6b's recorded 2,097,305, which includes #549).
// X2b: merged with main at 0ee850b9 (A6b, #548, v107, and CAP resume, #550), the goal mark and transition leaves, the definition of done and the budget need 2064 KiB (2,112,650 bytes measured, plus 450 for the CI run; +13,790 over CAP resume's recorded 2,098,860; D-334).
// ORCH-CTX: merged with main at f4fa35a9 (CAP, #555), the error a Session's worker MCP names when its own context read fails needs 2065 KiB (2,113,217 bytes measured, plus 450 for the CI run; +1,639 over main's 2,111,578 measured at f4fa35a9).
// WT-a: merged with main at db5d79d2 (DRIFT, #556, and ORCH-CTX, #557), the session git status, workspace branches list and workspace code-host show leaves and their protocol schemas need 2074 KiB (2,123,195 bytes measured, plus 450 for the CI run; +9,978 over ORCH-CTX's recorded 2,113,217, which includes #556; the step over 2073 KiB is main's growth (#556, #557, #559) under an unchanged WT-a delta; D-360).
// D-SPAWN: merged with main at 8fca959d (WT-a, #558), the session reconcile leaf, child supervision in the SDK and the child record schemas need 2084 KiB (2,133,278 bytes measured, plus 450 for the CI run; +10,083 over WT-a's recorded 2,123,195; D-361).
// D-366 (2026-11-27, for D-364): merged with main at fbdf9edb4 (DRIFT slice 2b, #566, and D-SPAWN slice 2, #568), the session pause leaf and the pause schemas the CLI pack carries need 2090 KiB (2,139,516 bytes measured, the same in the CI run; +6,238 over D-SPAWN's recorded 2,133,278).
// D-377 (2026-11-27, D-SPAWN slice 4): merged with main at cc06a6d76 (#577), the SDK's one resume path and the coordinator's resume routed through it need 2092 KiB (2,141,279 bytes measured; +1,227 over main's 2,140,052 measured at cc06a6d76, which left 108 under 2090 KiB; at 47ae4c868 the same change measured 2,140,979, +1,111 over 2,139,868).
// D-403 (2026-11-28, PLACEMENT-LIMIT): merged with main at a9edf2bd (#611), the limit column of `session placement show` and the refusal schema the CLI bundles need 2093 KiB (2,142,667 bytes measured; +1,334 over main's 2,141,333 measured at a9edf2bd, which left 875 under 2092 KiB).
// D-407 (2026-11-28, D-SPAWN P1-21): merged with main at 556ffc96 (#620), the refusal that names `session reconcile`, the line of a refused pass and the resume claim handed over by identity need 2094 KiB (2,143,831 bytes measured; +1,164 over main's 2,142,667 measured at 959274b0, which left 565 under 2093 KiB).
// D-414 (2026-11-28, Desktop goal ops): merged with main at 0e259c93 (#631, after #630), the Desktop projection of the four goal descriptors that the CLI bundles needs 2095 KiB (2,144,619 bytes measured, the same in the CI run; +504 over main's 2,144,115 measured at 0e259c93, which left 141 under 2094 KiB).
// D-413 (2026-11-28, ROUTINE-EDIT): merged with main at a8485839c (#634, after #632), the routine update and move leaves and the schemas the CLI bundles need 2114 KiB (2,164,066 bytes measured; +19,447 over main's 2,144,619 measured at a8485839c, which left 661 under 2095 KiB).
// D-427 (2026-11-28, MIT licence): merged with main at 2d46d5a4d (#640, after #635), the `LICENSE` the pack now carries (1,062 bytes), the licence field (20 bytes) and about 440 bytes in the generated notices and component list need 2116 KiB (2,165,836 bytes measured in CI; +1,522 over the 2,164,314 the CI run of 2d46d5a4d read, which left 422 under 2114 KiB).
// UXF-1a (2026-11-28): merged with main at f46770527 (#650, after #646), the revision `session start` and `session turn send` read without `--expected-revision`, the message after a revision that moved, the reader the goal commands share with them and the sessions Skill note need 2119 KiB (2,168,990 bytes measured; +3,154 over the 2,165,836 the CI run of #646 read, which left 948 under 2116 KiB. The ceiling also holds two pull requests that are not in that main and do not edit it: #645, +59 bytes, and #643, +448 bytes through the CLI README; 2,169,497 bytes in all, 359 under 2119 KiB).
// UXF-3 (2026-11-28): merged with main at 6ef01e7ac (UXF-5, #651), the reason and the one command that each local discovery failure prints need 2122 KiB (2,172,504 bytes measured; +2,853 over the 2,169,651 this build host measured at 6ef01e7ac, which left 205 under 2119 KiB: the local connector +2,007, the bundled entry +720, the connector's declarations +84, the status command +46, the connector's index +32 and the doctor check -36; 424 bytes stay under 2122 KiB. On fbbd0e5c6 (#644) the same change measured 2,172,212, +2,535. #656 lands beside this one without editing the ceiling; this figure does not subtract its measure).
// D-410 (2026-11-29, node.update.status): merged with main at cf07f4855 (UXF-3, #647), the new read and its command need 2124 KiB (2,174,946 bytes measured; +2,442 over main's 2,172,504 measured at cf07f4855, which left 424 under 2122 KiB; 30 bytes stay under 2124 KiB. Packed measures 684,009, +682, and fits 668 KiB by 23 bytes; standalone counts 378,409, +354, and fits 370 KiB by 471 bytes).
// SEC-12 (2026-11-29): merged with main at 869655902 (#703), the open handle, the owner check and the cleanup rule of the pairing redemption the CLI bundles need 2125 KiB (2,175,238 bytes measured; +292 over main's 2,174,946 measured at 869655902, which left 30 under 2124 KiB; 762 bytes stay under 2125 KiB. Packed measures 684,246, +237, and fits 669 KiB by 810 bytes; standalone counts 378,627, +218, and fits 370 KiB by 253 bytes).
// D-424 (2026-11-29, HLS-2): merged with main at 68f764706 (SEC-12, #679), setup from a file (`maia setup --config`: the file's schema, reader, plan and digest) and the hint of the shared `--json` refusal need 2136 KiB (2,186,793 bytes measured; +11,555 over the 2,175,238 this build host measured at 68f764706, which left 762 under 2125 KiB; 471 bytes stay under 2136 KiB).
const UNPACKED_CEILING_BYTES = 2136 * 1024;
// Hard ceiling on the standalone executable, in bytes of the brotli payload
// plus the loader, the unit `cli.standalone.bytes` measures. A change to it
// names its decision in the decision log, which keeps the measured history.
// D-211: 292,612 bytes today plus the 16 KiB of payload whose cold start was
// measured, with no cost beyond the noise of the host.
// D-274: the GitHub leaves (P1-33 PR1) need 305 KiB (311,676 bytes counted).
// D-273: the fleet stream (P1-12 N5) needs 303 KiB (309,328 bytes measured with DOCS-1d).
// D-266: the updater leaves (P1-42 U1-CLI) need 307 KiB (313,972 bytes counted with N5).
// D-271: the staged move and its declarations (P1-17 S1-SAFE) need 308 KiB (314,589 bytes counted with main).
// D-285: the goal leaves (GOAL-1a, GOAL-1b) need 310 KiB (316,667 bytes counted with S1-SAFE).
// D-284: the panel leaf (APP-2.3r) needs 311 KiB (317,844 bytes counted with GOAL-1a/1b).
// D-290: bundling the config reader (the managed-install fix) needs 317 KiB (324,602 bytes counted with PVL-1m).
// D-270: the two-phase Session fork (P1-14 S7) needs 318 KiB (324,707 bytes counted with D-290).
// D-291: the update state in `node list` (U1-LIST) stays within 318 KiB (324,861 bytes counted with S7).
// D-262: the turn attachment leaves (S8) need 319 KiB (326,461 bytes counted with D-291).
// D-275: the skills sync protocol scope (X1, slice 1) needs 320 KiB (327,276 bytes counted with S8).
// D-276: the routine trigger leaves (B5) need 323 KiB (329,815 bytes: main's 327,276 plus the +2,539 of this change; the CI size run is the exact check).
// DF-E: the routine runs and import leaves need 327 KiB (333,890 bytes counted with D-276).
// D-272: the placement leaf (P1-11 N4) needs 328 KiB (335,374 bytes counted with D-295).
// D-263: the registry's descriptors (P1-24 B2) need 329 KiB (336,799 bytes counted with the placement leaf).
// D-279: the person inbox (IN1) needs 331 KiB (338,790 bytes counted with the Session parent filter).
// PRJ-1a: the Project instructions leaves need 333 KiB (340,559 bytes counted with IN1).
// BRD-1b: the board task leaves need 332 KiB (339,456 bytes counted with D-295; +5,566 over DF-E's recorded 333,890).
// BRD-1b: one revision message and the path-form claim check need 333 KiB (340,051 bytes counted with BRD-1b).
// BRD-1b: with the placement leaf of main the board task leaves need 333 KiB (340,485 bytes counted).
// BRD-1b: with the registry's descriptors of main (P1-24 B2) the board task leaves need 334 KiB (341,693 bytes counted; +4,894 over main's recorded 336,799).
// BRD-1b: with the inbox and Project instructions leaves of main the board task leaves need 338 KiB (345,564 bytes counted; +5,005 over main's recorded 340,559).
// BRD-1m: the board post, reply, read and show leaves need 334 KiB (341,331 bytes counted with BRD-1b; +1,875 over BRD-1b's recorded 339,456).
// BRD-1m: with the placement leaf of main the board message leaves need 335 KiB (342,335 bytes counted).
// BRD-1c: the board plan leaf, task needs and plan bounds need 336 KiB (343,510 bytes counted with BRD-1m's tip, together with BRD-1n; +2,179 over BRD-1m's recorded 341,331).
// BRD-1n: the board assign and needs leaves and the thread promote share that measurement and ceiling.
// BRD-1c: merged with BRD-1m's tip and the placement leaf of main, the board plan, assign and needs leaves and the thread promote need 336 KiB (344,049 bytes counted).
// BRD-1h: the held-task views of session list and show and the board tasks list scopes need 335 KiB (342,141 bytes counted with BRD-1m; +810 over BRD-1m's recorded 341,331).
// BRD-1h: merged with BRD-1m's tip and the placement leaf of main, the held-task views and the board tasks list scopes still fit 335 KiB (342,819 bytes counted).
// BRD-1m: with the registry's descriptors of main (P1-24 B2) the board message leaves need 336 KiB (343,689 bytes counted; +1,996 over BRD-1b's recorded 341,693).
// BRD-1h: merged with BRD-1m at 9c52c157 (BRD-1b and main bd08e4a2 with B2, #369), the held-task views and the board tasks list scopes need 337 KiB (344,227 bytes counted; +538 over BRD-1m's recorded 343,689).
// BRD-1m: with the inbox and Project instructions leaves of main the board message leaves need 340 KiB (347,313 bytes counted; +1,749 over BRD-1b's recorded 345,564).
// BRD-1c: merged with BRD-1m at 05653135 (BRD-1b and main 23d8aca8 with the inbox and Project instructions leaves), the board plan, assign and needs leaves and the thread promote need 342 KiB (349,490 bytes counted; +2,177 over the 347,313 above).
// BRD-1h: merged with BRD-1m at 05653135 (BRD-1b squashed as #438, with the inbox and Project instructions leaves of main), the held-task views and the board tasks list scopes still fit 340 KiB (347,994 bytes counted; +681 over BRD-1m's recorded 347,313).
// BRD-1c: merged with main at 2fde80ac (BRD-1h and BRD-1o, #485), the board plan, assign and needs leaves, the thread promote and the held-task views need 342 KiB (350,108 bytes counted; +2,114 over main's recorded 347,994).
// PRJ-1b: merged with main at bc08eeb2 (BRD-1c, BRD-1n, #486), the Project knowledge leaves (list, add, rm) need 346 KiB (353,606 bytes counted; +3,498 over main's recorded 350,108).
// X1: merged with main at c23728ba (PRJ-1b, #488), the skills sync show, apply and rollback leaves need 349 KiB (357,041 bytes counted; +3,449 over main's 353,592 measured at c23728ba).
// WU3-1: merged with main at c025c572 (B1, #494, and A6, #505), the update check and policy leaves still fit 349 KiB (356,990 bytes counted).
// D-317: merged with main at b5aecd3d (WU3-1, #516), the session spawn leaf and `session stop --children` (A7) need 351 KiB (358,782 bytes counted; +1,792 over WU3-1's recorded 356,990).
// WU3-2: merged with A7 (#504, D-317), the update apply leaf still fits 351 KiB (359,265 bytes counted; +483 over the 358,782 A7 counted).
// WU3-4: with A7 (#504) and WU3-2 on main, the Web line of the update check still fits 351 KiB (359,246 bytes counted; 19 under the 359,265 WU3-2 counted).
// SEC: merged with main at c579f6e5 (WU3-4, #527), the secret set leaf needs 353 KiB (360,886 bytes counted; +1,640 over WU3-4's recorded 359,246; D-314).
// D8-RT: merged with main at a1832fe7 (SEC, #518, v102), the session setup apply leaf still fits 353 KiB (361,428 bytes counted; +542 over SEC's recorded 360,886).
// B3: merged with main at 9ec3c9f3 (D8-RT, #493, v103), the principal add, list and revoke leaves need 355 KiB (362,666 bytes counted; +1,238 over D8-RT's recorded 361,428).
// X2a: merged with main at 1321322b (B3, #523), the Session command leaves and their protocol scope need 356 KiB (364,092 bytes counted; +1,426 over B3's recorded 362,666).
// D-320: merged with main at 7fe5efd1 (X2a, #537), the spawn caps show and set leaves and the parent standing a spawn reads on every Node (CAP) need 357 KiB (365,557 bytes counted; +1,465 over X2a's recorded 364,092).
// B4: merged with main at eaee57dd (CAP, #541, v105), the confirmation of a bot's proposal in `maia inbox` needs 359 KiB (366,734 bytes counted; +1,177 over CAP's recorded 365,557).
// X2b: merged with main at 0ee850b9 (A6b, #548, v107, and CAP resume, #550), the goal mark and transition leaves, the definition of done and the budget need 360 KiB (368,609 bytes counted; +1,875 over B4's recorded 366,734; D-334).
// ORCH-CTX: merged with main at f4fa35a9 (CAP, #555), the error a Session's worker MCP names when its own context read fails needs 361 KiB (368,930 bytes counted; +451 over main's 368,479 measured at f4fa35a9).
// D-360: the worktree git operations (WT1–WT6) add about 1.5 KiB of CLI per slice (leaves plus the result schemas the CLI bundles); one raise covers the three slices instead of one decision per slice. Measured 370,439 bytes (WT-a merged with main at db5d79d2, DRIFT, #556, and ORCH-CTX, #557, unchanged at e846c99c; +1,509 over ORCH-CTX's recorded 368,930).
// D-SPAWN: merged with main at 8fca959d (WT-a, #558), the session reconcile leaf and child supervision still fit 364 KiB (372,352 bytes counted; D-361).
// D-366 (2026-11-27, for D-364): merged with main at fbdf9edb4 (DRIFT slice 2b, #566, and D-SPAWN slice 2, #568), the session pause leaf and the pause schemas the CLI bundles need 365 KiB (372,899 bytes counted; the leaf alone added 233 bytes before that merge).
// HOST-KIND (2026-11-27): merged with main at 9cc353537 (READS-429, #576), the saturation kind and its resource in the error schema the CLI bundles still fit 365 KiB (373,693 bytes counted; +272 over main's 373,421 measured at 9cc353537).
// D-393 (2026-11-27, D-SPAWN): merged with main at 60cd01e47 (#592), the walk of a whole subtree behind `session stop --children` and `session reconcile` needs 367 KiB (374,695 bytes counted, plus 272 for the host-kind change in the merge queue (#587), which lands before or after this one: 374,967; 366 KiB holds 374,784, so 367 KiB is the smallest whole KiB that holds both, with 841 bytes left). First counted at 3d0c51c3d (#582): 374,809, +1,455 over main's 373,354.
// D-413 (2026-11-28, ROUTINE-EDIT): merged with main at a8485839c (#634, after #632), the routine update and move leaves and the schemas the CLI bundles need 369 KiB (376,995 bytes counted; +1,303 over main's 375,692 measured at a8485839c, which left 116 under 367 KiB).
// UXF-3 (2026-11-28): merged with main at 6ef01e7ac (UXF-5, #651), the reason and the one command that each local discovery failure prints need 370 KiB (378,055 bytes counted; +541 over the 377,514 this build host counted at 6ef01e7ac, which left 342 under 369 KiB; 825 bytes stay under 370 KiB. On fbbd0e5c6 (#644) the same change counted 377,807, +296, and fit 369 KiB by 49 bytes. #656 lands beside this one without editing the ceiling; this figure does not subtract its count).
// D-424 (2026-11-29, HLS-2): merged with main at 68f764706 (SEC-12, #679), setup from a file (`maia setup --config`: the file's schema, reader, plan and digest) and the hint of the shared `--json` refusal need 372 KiB (380,051 bytes counted; +1,424 over the 378,627 this build host counted at 68f764706, which left 253 under 370 KiB; 877 bytes stay under 372 KiB).
const STANDALONE_CEILING_BYTES = 372 * 1024;
// EF2: Effect Schema, Stream and Node's Stdio load on first use; on the
// startup path they would cost every invocation about 10 ms.
const DEFERRED_EFFECT_MODULES =
  /\/effect\/dist\/(?:Schema|Stream|Stdio)\.js$|\/platform-node-shared\/dist\/NodeStdio\.js$/u;
const PROCESS_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const PROCESS_TIMEOUT_MS = 60_000;
const HELP_PROCESS_MAX_BUFFER_BYTES = 131_072;
const HELP_PROCESS_TIMEOUT_MS = 5000;
const FORBIDDEN_PACK_FRAGMENTS = [
  "registry-lock.json",
  "plugins/",
  ".codex-plugin",
  ".maia-plugin",
] as const;
const ABSENT_HELP_FAMILIES = ["skill", "guidance"] as const;
const ABSENT_STANDALONE_FRAGMENTS = [
  "Do not invent verbs. Do not write `~/.codex`, `~/.claude`",
  "Coordinate source-candidate, release-disabled local-v1 Maia Runs",
] as const;

type PackedFile = {
  readonly path: string;
};

type PackInventory = {
  readonly entryCount: number;
  readonly files: readonly PackedFile[];
  readonly size: number;
  readonly unpackedSize: number;
};

type BundleInput = {
  readonly imports: readonly {
    readonly external?: boolean;
    readonly kind: string;
    readonly path: string;
  }[];
};

type BundleInputs = Readonly<Record<string, BundleInput>>;

/** Modules a bundle entry evaluates before any dynamic import resolves. */
const staticClosure = (
  inputs: BundleInputs,
  entry: string,
  seen: ReadonlySet<string> = new Set(),
): ReadonlySet<string> => {
  const input = inputs[entry];
  if (seen.has(entry) || input === undefined) return seen;
  return input.imports
    .filter(
      (item) => item.kind === "import-statement" && item.external !== true,
    )
    .reduce<ReadonlySet<string>>(
      (visited, item) => staticClosure(inputs, item.path, visited),
      new Set([...seen, entry]),
    );
};

/** Node clients, local Node discovery and the SDK Node transport. */
const isNodeOperationModule = (path: string): boolean =>
  /^src\/[^/]+\/client\.ts$/u.test(path) ||
  path.startsWith("src/local-node/") ||
  path.includes("/sdk/dist/node/");

const sha256 = (bytes: Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

const listRelativeFiles = (root: string): string[] => {
  const visit = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const absolute = `${directory}/${entry.name}`;
      return entry.isDirectory()
        ? visit(absolute)
        : [relative(root, absolute).replaceAll("\\", "/")];
    });
  return visit(root).toSorted();
};

const frontmatterKeys = (text: string): string[] => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text);
  assert.ok(match);
  return [
    ...new Set(
      (match[1] ?? "")
        .split(/\r?\n/u)
        .filter((line) => line.trim() !== "" && !line.startsWith("  "))
        .map((line) => {
          const separator = line.indexOf(":");
          assert.ok(separator > 0);
          return line.slice(0, separator).trim();
        }),
    ),
  ].toSorted();
};

const readPackInventory = (): PackInventory => {
  const pack = spawnSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts"],
    {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
      maxBuffer: PROCESS_MAX_BUFFER_BYTES,
      timeout: PROCESS_TIMEOUT_MS,
    },
  );
  assert.equal(pack.error, undefined);
  assert.equal(pack.status, 0);
  const parsed: unknown = JSON.parse(pack.stdout);
  const record = Array.isArray(parsed) ? parsed[0] : parsed;
  assert.equal(typeof record, "object");
  assert.ok(record);
  const inventory = record as PackInventory;
  assert.equal(typeof inventory.size, "number");
  assert.equal(typeof inventory.unpackedSize, "number");
  assert.equal(typeof inventory.entryCount, "number");
  assert.equal(Array.isArray(inventory.files), true);
  return inventory;
};

// Guidance drift: the CLI's own resolution (`parseArguments`,
// `resolveCommand`) must take every `maia ...` command a Skill shows. Known
// gap: the test compares a leaf's own options with its usage text, the declared
// surface, and a runner's option Set could still disagree with it, and so could its
// extra arguments after a leaf (`maia version frobnicate`), which the runners
// count. The test
// also does not repeat parseInvocation's rule that rejects a second `--json`. Skills use
// one simple style; any other form is a finding, so nothing hides:
// single-backtick spans or fences of three backticks or tildes, no
// backslashes, no `--flag=value`, and quotes around whole words.
const USAGE_FLAG = /(?<![\w-])--?[A-Za-z][\w-]*/gu;
const INLINE_SPAN = /(?<!`)`maia\s+([^`\n]+)`(?!`)/gu;
const FENCE = /^ {0,3}(```|~~~)(?![`~])[^\n]*\n([\s\S]*?)^ {0,3}\1/gmu;
const LONG_FENCE = /^ {0,3}(`{4,}|~{4,})[^\n]*\n([\s\S]*?)^ {0,3}\1/gmu;
const DOUBLE_SPAN = /``+[^`\n]*\bmaia\s/gu;
const FENCE_OPENER = /^ {0,3}(?:```|~~~)(?![`~])/u;
const LONG_FENCE_OPENER = /^ {0,3}(?:`{4,}|~{4,})/u;
const PLACEHOLDER = /<[^<>\n]*>/gu;

/** Splits a command into words, keeping plain quoted text in one word. */
const splitWords = (line: string): string[] =>
  [
    ...line.matchAll(/(?<!\S)"([^"]*)"(?!\S)|(?<!\S)'([^']*)'(?!\S)|(\S+)/gu),
  ].map((match) => match[1] ?? match[2] ?? match[3] ?? "");

const globalFlags = new Set(
  createHelpTree("guidance").globalOptions.flatMap((option) =>
    option.match(USAGE_FLAG),
  ),
);

/** Options the leaf's usage does not declare; a bare `--` ends them where the usage shows a `--` separator. */
const unknownOptions = (rest: readonly string[], usages: readonly string[]) => {
  const declared = new Set(
    usages.flatMap((usage) => usage.match(USAGE_FLAG) ?? []),
  );
  const separator = rest.indexOf("--");
  const declaresSeparator = usages.some((usage) =>
    /(?<![\w-])--(?![\w-])/u.test(usage),
  );
  // An undeclared separator is one finding; the tokens after it stay unchecked.
  const end = declaresSeparator || separator === -1 ? separator : separator + 1;
  return (end === -1 ? rest : rest.slice(0, end))
    .filter((token) => /^-./u.test(token))
    .filter((name) => !declared.has(name) && !globalFlags.has(name));
};

const isFamilyMention = (tokens: readonly string[]): boolean => {
  const { consumed, node } = findNode(tokens);
  return (
    consumed > 0 &&
    consumed === tokens.length &&
    node.forms.length === 0 &&
    node.children.length > 0
  );
};

/** The form this test does not support in one command, if any. */
const unsupportedForm = (command: string, words: readonly string[]) => {
  const end = words.indexOf("--");
  const head = end === -1 ? words : words.slice(0, end);
  if (command.includes("\\")) return "backslash";
  if (words.some((word) => /["']/u.test(word))) return "stray quote";
  return head.some((word) => /^-.*=/u.test(word)) ? "--flag=value" : undefined;
};

const inspectCommand = (command: string): string[] => {
  const words = splitWords(command.replaceAll(PLACEHOLDER, "x"));
  const unsupported = unsupportedForm(command, words);
  if (unsupported !== undefined)
    return [`maia ${command}: unsupported form (${unsupported})`];
  try {
    const parsed = parseArguments(words);
    if (isFamilyMention(parsed.tokens)) return [];
    const { node, rest } = resolveCommand(parsed);
    const usages = node.forms.map((form) => form.usage);
    return unknownOptions(rest, usages).map(
      (name) => `maia ${command}: unknown option ${name}`,
    );
  } catch (error) {
    if (!(error instanceof CliArgumentError)) throw error;
    return [`maia ${command}: ${error.message}`];
  }
};

/** Command lines in fences of three backticks or tildes. */
const fencedCommands = (markdown: string): string[] =>
  [...markdown.matchAll(FENCE)].flatMap((block) =>
    (block[2] ?? "")
      .split("\n")
      .map((line) => /^\s*(?:\$ )?maia\s+(.+)$/u.exec(line)?.[1])
      .filter((command): command is string => command !== undefined),
  );

/** Code that shows `maia ` in a form this test does not read. */
const unsupportedBlocks = (rest: string): string[] => {
  const lines = rest.split("\n");
  return [
    ...[...rest.matchAll(DOUBLE_SPAN)].map(() => "double-backtick span"),
    ...[...rest.matchAll(LONG_FENCE)]
      .filter((block) => /\bmaia\s/u.test(block[2] ?? ""))
      .map(() => "fence of four or more"),
    ...(lines.some((line) => FENCE_OPENER.test(line)) ||
    rest
      .replaceAll(LONG_FENCE, "")
      .split("\n")
      .some((line) => LONG_FENCE_OPENER.test(line))
      ? ["unclosed fence"]
      : []),
    ...(lines.some(
      (line) =>
        !FENCE_OPENER.test(line) && (line.match(/`/gu)?.length ?? 0) % 2 === 1,
    )
      ? ["code span across lines"]
      : []),
  ];
};

/** Every command or option a Skill shows that the CLI would refuse. */
const findGuidanceDrift = (markdown: string): string[] => {
  const rest = markdown.replaceAll(FENCE, "");
  return [
    ...unsupportedBlocks(rest).map((form) => `unsupported form (${form})`),
    ...[
      ...[...rest.matchAll(INLINE_SPAN)].map((match) => match[1] ?? ""),
      ...fencedCommands(markdown),
    ].flatMap(inspectCommand),
  ];
};

void test("guidance names only commands and flags the command tree has", () => {
  const bundles = readdirSync(GUIDANCE_ROOT);
  assert.ok(bundles.length > 0);
  const drift = bundles.flatMap((bundle) =>
    findGuidanceDrift(
      readFileSync(`${GUIDANCE_ROOT}/${bundle}/SKILL.md`, "utf8"),
    ).map((finding) => `${bundle}: ${finding}`),
  );
  assert.deepEqual(drift, []);
});

void test("the guidance drift check accepts what the CLI accepts", () => {
  const valid = [
    "`maia --json session list --project <p>`",
    "`maia --profile dev session list`",
    "`maia --node prod session list`",
    "`maia session --json list`",
    "`maia help session list`",
    "Use `maia session` and `maia --json node`.",
    "`maia agent --print 'explain --bogus usage'`",
    "`maia agent --print -- --bogus=text`",
    "```sh\n$ maia session list --limit 5\n```",
    "~~~sh\nmaia session list --limit 5\n~~~",
    "   ```sh\nmaia session list\n   ```",
  ];
  valid.forEach((markdown) => {
    assert.deepEqual(findGuidanceDrift(markdown), [], markdown);
  });
});

void test("the guidance drift check reports what the CLI refuses", () => {
  const invalid = [
    "`maia frobnicate now`",
    "`maia --json session list --bogus <x>`",
    "`maia session frobnicate`",
    "`maia session --bogus`",
    "`maia --profile status frobnicate`",
    "`maia help session frobnicate`",
    "`maia --node prod version`",
    "`maia session list --BOGUS`",
    "`maia session list --bad_flag`",
    "`maia session list -Z`",
    "`maia session list -- --bogus`",
    "`maia session list --all --`",
    "`maia session list ---bogus`",
    "```sh\n$ maia session create --bogus\n```",
    "~~~sh\nmaia session list --bogus\n~~~",
    "   ```sh\nmaia session list --bogus\n   ```",
  ];
  invalid.forEach((markdown) => {
    assert.equal(findGuidanceDrift(markdown).length, 1, markdown);
  });
});

void test("the guidance drift check reports forms it does not read", () => {
  const unsupported = [
    "``maia session list``",
    "````sh\nmaia session list\n````",
    "```sh\nmaia session list \\\n  --limit 5\n```",
    "`maia session list --limit=5`",
    "`maia agent --print 'a\\nb'`",
    "`maia agent --print 'unbalanced`",
    '`maia "session"list`',
    "````sh\nmaia session list\n",
    "`maia session list\n--limit 5`",
    "```sh\nmaia session list\n",
  ];
  unsupported.forEach((markdown) => {
    const findings = findGuidanceDrift(markdown);
    assert.equal(findings.length, 1, markdown);
    assert.match(findings[0] ?? "", /unsupported form/u, markdown);
  });
});

void test("locks published SKILL.md copies to the HPS0 fixture digests", () => {
  const published = listRelativeFiles(GUIDANCE_ROOT);
  assert.deepEqual(published, [
    "maia-cli/SKILL.md",
    "maia-node/SKILL.md",
    "maia-orchestration/SKILL.md",
    "maia-sessions/SKILL.md",
  ]);

  const sizes = SKILL_COPIES.map((copy) => {
    const product = readFileSync(`${GUIDANCE_ROOT}/${copy.bundle}/SKILL.md`);
    if (HPS0_BUNDLES.has(copy.bundle)) {
      const fixture = readFileSync(`${FIXTURE_ROOT}/${copy.bundle}/SKILL.md`);
      assert.equal(product.equals(fixture), true);
    }
    assert.equal(sha256(product), copy.digest);
    assert.ok(product.byteLength <= MAX_SKILL_BYTES);
    assert.deepEqual(frontmatterKeys(product.toString("utf8")), [
      "description",
      "name",
    ]);
    return product.byteLength;
  });
  assert.ok(
    sizes.reduce((total, size) => total + size, 0) <= MAX_GUIDANCE_BYTES,
  );
});

void test("keeps registry locks, scripts, and plugins out of the published tree", () => {
  const published = listRelativeFiles(GUIDANCE_ROOT);
  assert.equal(
    published.some((path) => path.endsWith("registry-lock.json")),
    false,
  );
  assert.equal(
    published.some((path) => path.split("/").includes("scripts")),
    false,
  );
  assert.equal(
    published.some((path) =>
      FORBIDDEN_PACK_FRAGMENTS.some((fragment) => path.includes(fragment)),
    ),
    false,
  );

  const manifest = JSON.parse(readFileSync(PACKAGE_MANIFEST_PATH, "utf8")) as {
    readonly files: readonly string[];
  };
  assert.equal(manifest.files.includes("guidance"), true);
  assert.equal(manifest.files.includes("scripts"), false);
});

void test("npm pack inventory publishes only the digest-locked guidance copies", () => {
  const inventory = readPackInventory();
  const paths = inventory.files.map((file) => file.path).toSorted();
  assert.equal(paths.includes("guidance/maia-cli/SKILL.md"), true);
  assert.equal(paths.includes("guidance/maia-orchestration/SKILL.md"), true);
  assert.deepEqual(
    paths.filter((path) => path.startsWith("guidance/")),
    SKILL_COPIES.map((copy) => `guidance/${copy.bundle}/SKILL.md`),
  );
  assert.equal(
    paths.some((path) =>
      FORBIDDEN_PACK_FRAGMENTS.some((fragment) => path.includes(fragment)),
    ),
    false,
  );
  assert.equal(
    paths.some((path) => /(^|\/)scripts(\/|$)/u.test(path)),
    false,
  );
});

// D-206: the build packs what the documented library entry reaches.
void test("packs no module or declaration the library entry cannot reach, and none it needs is missing", () => {
  const check = spawnSync(
    process.execPath,
    [join(PACKAGE_ROOT, "scripts", "prune-library.mjs"), "--check"],
    { encoding: "utf8", timeout: PROCESS_TIMEOUT_MS },
  );
  assert.equal(check.error, undefined);
  assert.equal(check.status, 0, check.stderr);
});

type LibraryFile = readonly [name: string, text: string];

const pruneCheck = (files: readonly LibraryFile[]) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-cli-closure-"));
  try {
    files.forEach(([name, text]) => {
      writeFileSync(join(directory, name), text);
    });
    const check = spawnSync(
      process.execPath,
      [
        join(PACKAGE_ROOT, "scripts", "prune-library.mjs"),
        "--check",
        directory,
      ],
      { encoding: "utf8", timeout: PROCESS_TIMEOUT_MS },
    );
    assert.equal(check.error, undefined);
    return { status: check.status, stderr: check.stderr };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

const CLOSED_LIBRARY: readonly LibraryFile[] = [
  ["index.d.ts", 'export type { Leaf } from "./leaf.js";\n'],
  ["index.js", 'export { leaf } from "./leaf.js";\n'],
  [
    "leaf.d.ts",
    "export type Leaf = number;\nexport declare const leaf: Leaf;\n",
  ],
  ["leaf.js", "export const leaf = 1;\n"],
];

const without = (name: string) =>
  CLOSED_LIBRARY.filter(([file]) => file !== name);

const replacing = (name: string, text: string) =>
  CLOSED_LIBRARY.map(([file, old]): LibraryFile => [
    file,
    file === name ? text : old,
  ]);

void test("the prune guard accepts a closed library and rejects a surplus, a missing leaf and a missing declaration", () => {
  assert.equal(pruneCheck(CLOSED_LIBRARY).status, 0);
  assert.match(
    pruneCheck([...CLOSED_LIBRARY, ["extra.js", "export {};\n"]]).stderr,
    /Unreachable library files[^]*extra\.js/u,
  );
  const noLeaf = pruneCheck(without("leaf.js"));
  assert.equal(noLeaf.status, 1);
  assert.match(noLeaf.stderr, /missing:\n[^]*leaf\.js/u);
  const noDeclaration = pruneCheck(without("leaf.d.ts"));
  assert.equal(noDeclaration.status, 1);
  assert.match(noDeclaration.stderr, /missing:\n[^]*leaf\.d\.ts/u);
});

void test("the prune guard follows a template-literal dynamic import and fails on one it cannot resolve", () => {
  assert.equal(
    pruneCheck(
      replacing("index.js", "export const load = () => import(`./leaf.js`);\n"),
    ).status,
    0,
  );
  [
    "export const load = (name) => import(`./${name}.js`);\n",
    'export const load = (name) => import("./" + name);\n',
  ].forEach((source) => {
    const dynamic = pruneCheck(replacing("index.js", source));
    assert.equal(dynamic.status, 1);
    assert.match(
      dynamic.stderr,
      /Dynamic import of no fixed module[^]*index\.js/u,
    );
  });
});

// Packs the package under umask 022 and unpacks the tarball into a temporary
// node_modules, where the workspace dependencies link to their built copies
// (the install step needs no network).
const installPackedPackage = (consumer: string) => {
  const packed = spawnSync(
    "sh",
    [
      "-c",
      'umask 022 && npm pack --json --ignore-scripts --pack-destination "$1"',
      "sh",
      consumer,
    ],
    {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
      maxBuffer: PROCESS_MAX_BUFFER_BYTES,
      timeout: PROCESS_TIMEOUT_MS,
    },
  );
  assert.equal(packed.status, 0, packed.stderr);
  const [{ filename }] = JSON.parse(packed.stdout) as [{ filename: string }];
  const installed = join(consumer, "node_modules", "@maiaos", "cli");
  mkdirSync(installed, { recursive: true });
  const unpacked = spawnSync(
    "tar",
    ["-xzf", join(consumer, filename), "--strip-components=1", "-C", installed],
    { encoding: "utf8", timeout: PROCESS_TIMEOUT_MS },
  );
  assert.equal(unpacked.status, 0, unpacked.stderr);
  const manifest = JSON.parse(
    readFileSync(join(installed, "package.json"), "utf8"),
  ) as { dependencies: Record<string, string> };
  Object.keys(manifest.dependencies).forEach((name) => {
    const link = join(consumer, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(realpathSync(join(PACKAGE_ROOT, "node_modules", name)), link);
  });
};

void test("a consumer imports and type-checks the packed library entry", () => {
  const consumer = mkdtempSync(join(tmpdir(), "maia-cli-consumer-"));
  try {
    installPackedPackage(consumer);
    const imported = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        'const library = await import("@maiaos/cli"); console.log(typeof library.makeCli, typeof library.runCli);',
      ],
      { cwd: consumer, encoding: "utf8", timeout: PROCESS_TIMEOUT_MS },
    );
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(imported.stdout.trim(), "function function");
    writeFileSync(
      join(consumer, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "nodenext",
          moduleResolution: "nodenext",
          noEmit: true,
          skipLibCheck: false,
          strict: true,
          target: "es2023",
          types: [],
        },
        files: ["consumer.ts"],
      }),
    );
    writeFileSync(
      join(consumer, "consumer.ts"),
      'import { type CliDependencies, type CliIo, makeCli, runCli } from "@maiaos/cli";\nexport type Surface = [typeof makeCli, typeof runCli, CliDependencies, CliIo];\n',
    );
    const compiled = spawnSync(
      join(PACKAGE_ROOT, "node_modules", ".bin", "tsc"),
      ["--project", consumer, "--pretty", "false"],
      {
        cwd: consumer,
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_BUFFER_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
    );
    assert.equal(compiled.error, undefined);
    // Declarations of other packages may fail under this strict setup; an error
    // in the consumer or inside this package counts.
    assert.deepEqual(
      compiled.stdout
        .split("\n")
        .filter(
          (line) =>
            line.includes("consumer.ts") ||
            line.includes("node_modules/@maiaos/cli/"),
        ),
      [],
    );
  } finally {
    rmSync(consumer, { force: true, recursive: true });
  }
});

void test("keeps the pack within its fixed envelope", () => {
  const inventory = readPackInventory();
  assert.ok(inventory.size <= PACKED_CEILING_BYTES, String(inventory.size));
  assert.ok(
    inventory.unpackedSize <= UNPACKED_CEILING_BYTES,
    String(inventory.unpackedSize),
  );
});

/** The reader of the sizes the build records beside the executable. */
type PayloadReader = {
  readonly readPayloadSizes: (
    executable: string,
    sidecar: string,
  ) => string | { readonly loaderBytes: number; readonly payloadBytes: number };
};

/** The bytes the gate counts, from the one reader the size gate uses. */
const countedPayloadBytes = async () => {
  const reader = (await import(
    new URL("../../../../scripts/lib/standalone-payload.mjs", import.meta.url)
      .href
  )) as PayloadReader;
  const sizes = reader.readPayloadSizes(CLI_BIN_PATH, CLI_PAYLOAD_SIZES_PATH);
  assert.notEqual(typeof sizes, "string", String(sizes));
  assert.ok(typeof sizes !== "string");
  return sizes.loaderBytes + sizes.payloadBytes;
};

void test("keeps the current standalone footprint within its ceiling", async () => {
  const standaloneText = readFileSync(CLI_BIN_PATH, "utf8");
  const counted = await countedPayloadBytes();
  assert.ok(counted <= STANDALONE_CEILING_BYTES, String(counted));
  assert.deepEqual(
    ABSENT_STANDALONE_FRAGMENTS.filter((fragment) =>
      standaloneText.includes(fragment),
    ),
    [],
  );
});

void test("keeps Node clients off the startup and help paths", () => {
  const { inputs } = JSON.parse(readFileSync(CLI_METAFILE_PATH, "utf8")) as {
    readonly inputs: BundleInputs;
  };
  const startup = [...staticClosure(inputs, "src/bin/maia.ts")];
  const help = [
    ...staticClosure(inputs, "src/index.ts"),
    ...staticClosure(inputs, "src/command-tree/index.ts"),
  ];
  assert.ok(startup.includes("src/command-line/input/stdin.ts"));
  assert.ok(help.includes("src/command-tree/tree.ts"));
  assert.deepEqual([...startup, ...help].filter(isNodeOperationModule), []);
  assert.deepEqual(
    startup.filter(
      (path) =>
        path.includes("/sdk/dist/") ||
        path === "src/command-line/emit/output.ts",
    ),
    [],
  );
  assert.deepEqual(
    startup.filter((path) => DEFERRED_EFFECT_MODULES.test(path)),
    [],
  );
});

void test("keeps skill and guidance out of the built command tree", () => {
  const names = commandTree().children.map((command) => command.name);
  assert.deepEqual(
    names.filter((name) =>
      (ABSENT_HELP_FAMILIES as readonly string[]).includes(name),
    ),
    [],
  );
  const built = spawnSync(process.execPath, [CLI_BIN_PATH, "help", "--json"], {
    encoding: "utf8",
    maxBuffer: HELP_PROCESS_MAX_BUFFER_BYTES,
    timeout: HELP_PROCESS_TIMEOUT_MS,
  });
  assert.equal(built.error, undefined);
  assert.equal(built.status, 0);
  const parsed = JSON.parse(built.stdout) as {
    readonly result: {
      readonly commands: readonly { readonly name: string }[];
    };
  };
  assert.deepEqual(
    parsed.result.commands.map((command) => command.name),
    names,
  );
  ABSENT_HELP_FAMILIES.forEach((family) => {
    const absent = spawnSync(
      process.execPath,
      [CLI_BIN_PATH, "--json", "help", family],
      {
        encoding: "utf8",
        maxBuffer: HELP_PROCESS_MAX_BUFFER_BYTES,
        timeout: HELP_PROCESS_TIMEOUT_MS,
      },
    );
    assert.equal(absent.status, 64);
    assert.ok(
      String(JSON.parse(absent.stderr).error.message).startsWith(
        `Unknown command '${family}'.`,
      ),
    );
  });
});
