## Cutover goal v2: headless control plane

The current goal makes Maia a complete headless, CLI-first control plane for coding-agent Sessions
across connected Nodes: from one CLI, and from MCP where an operation is exposed, a person drives
any Claude Code or Codex Session on any connected Node. Proof for every item lives on the
[cutover tracking issue](https://github.com/vllnt/maia/issues/315): commands, commit SHA, CI run.
No Desktop, mobile or other UI slice is in this goal; H6, U1 and D8 are split into a headless half
(in the goal) and a client half (not in it).

- **Phase 0:** G2, C1, DOC, plus DX-BASE, DX-LEAN, DX-GATE and a Phase 0 DX-IMPROVE.
  The DoD ledger is [`.mission/DOD.md`](./.mission/DOD.md).
- **Phase 1, in this order** (parallel lanes may start once their Depends are done):
  1. GEN (lands first and stays red until it is fail-closed and green); H1a, H1b, then H2, H3, H7
     and H6-CLI.
  2. N1 and MEM, in parallel with H6-CLI; N4 after N1 and H6-CLI.
  3. S6, S7 and S8 after H1b; D8-RT after S7; QCAN on the existing queue; S1-SAFE qualifies the
     existing move.
  4. A7 after H1a and N4, with CAP and D-SPAWN; X2a and X2b after H1a and A7.
  5. N2, N3, N5, IN1; B2, B1, B3, B4, B5, B6, B7 and AUTH as their Depends land.
  6. A6 after N4, A6b after A6 and D8-RT; PR1 after D-233; X1 after D-234; SEC after IN1 (the A3 vault stays deferred).
     DRIFT after N5, IN1 and X2b.
  7. ZU1a to ZU1e and U1-CLI. From then on DX-SHIP is mandatory: every canary reaches Nodes through
     that update path with no dropped Session.
- **Phase 1 exit:** every Phase 0 and Phase 1 row is a source candidate on origin/main at one
  recorded commit, with the B7 qualification, a Phase 1 DX-IMPROVE, DX-IMPROVE-1, DX-SHIP-1, DX-GATE-1,
  a green DX-GATE, DX-SHIP, and
  both proofs per item, or an owner-accepted exemption recorded on the tracking issue (100% of Phase 1 items; an item with one proof and no exemption blocks the exit): an A proof from test Nodes (two local Nodes plus the Linux runner) and a B proof from a separate private
  verification on real Nodes, reported as a generic summary. The exit also needs green PR CI on that commit, every Phase 0 and Phase 1 row current in this file and in `.mission/DOD.md`, and a generic multi-Node soak summary with 0 release-blocking gaps; 0 Phase 0 or Phase 1 items stay open, and any open item or release-blocking gap refuses the exit.

Later in this goal, not in Phase 1: computer-use tools (X3, D-X3; the Session browser is
BROWSER-1), rewind to a
checkpoint (RW), edit and reorder queued messages (QED). Phase 2 opens after the Phase 1 exit; its exit needs every opened Phase 2 item ticked at one recorded commit, with a new DX-IMPROVE, a green DX-GATE and DX-SHIP (0 dropped Sessions per canary); any open opened item refuses it.

