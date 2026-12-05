## Order

M0 lands the work in flight. M1 to M4 run in parallel in different lanes. M5 and M6 project the
operations of M1 to M4; M7 needs IN1, B5 and N4; M8 needs B2, B1 and S47b. D0 design runs in
parallel and freezes each screen before its client slice. DOCS-1 started right after the first H2 slice, before the remaining H2 slices, CFG-1 and CLI-1 (H2 and DOCS-1a to DOCS-1d are on main).
CFG-1 follows H2, CLI-1 follows CFG-1, AX-1 follows CLI-1, and BRD-1 follows AX-1.
PRJ-1 and MEM-A (owner, 23 November, D-287) follow the dated DF rows: MEM-A starts after APP-2.3s,
and PRJ-1c takes the Project scope from MEM-A1 and MEM-A3.
GOAL-1 follows CLI-1b, CLI-1c and X2b, and may run in parallel with AX-1.
SKL-1 follows CLI-1g and X1, and may run in parallel with AX-1 and GOAL-1.
IMG-1 (released Node image) and REC-1 (snapshot and restore) may run in parallel with Phase 1 once
ZU1c is done; SLEEP-1 follows A2, A6 and B5. PRV-1 follows H7, and may run in parallel with IMG-1
and REC-1 once H7 is done; ACP-speaking CLIs in PRV-1 also need H4. IMP-1 follows CLI-1b and
CLI-1c, and may run in parallel with later Phase 1 work. COE-1 extends the discovery operations on
main: COE-1a comes first, then COE-1b, then COE-1c to COE-1e, then COE-1f; COE-1g also follows
IMP-1a and IMP-1d. CUT-1 follows the Goal v2 Phase 1 exit
and IMP-1d. COST-1, POL-1, CAS-1 and ENT-1 stay under Later, gated.
PVL-1 follows SEC, N3, X1, H7, ZU1a and ZU1c and is proposed as the first headless track of
Phase 2; PVL-1a and PVL-1b may start in parallel with the Phase 1 tail once their Depends are done.

