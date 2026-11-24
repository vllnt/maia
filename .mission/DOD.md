# Goal v2 definition-of-done ledger

One row per DoD item of the Goal v2 cutover, with the brief's numbering and IDs. Proof for each
tick also goes on the [cutover tracking issue](https://github.com/vllnt/maia/issues/315). Slice
details live in [`ROADMAP.md`](../ROADMAP.md); this ledger records whether each item is proven.

## Rules

- **No self-ticks.** The builder never ticks its own item. Before a tick, an independent reviewer
  sub-agent or CI reruns the check on the candidate revision. **Rerun by** names who did it
  (`CI <run id>`, `reviewer <agent id>` or `lead`); a row without it is not ticked.
- **Proof** is the `origin/main` commit SHA plus the CI run id. A proof from the separate private
  verification process is marked **B**; a proof from test Nodes (two local Nodes plus the Linux
  runner) is marked **A**. Phase 1 items need both.
- **One item per row.** A PR names the DoD IDs it serves; work that maps to no ID is out of scope
  and goes on the tracking issue instead.
- **States:** `open`, `in progress` (a PR is open), `ticked` (proof and rerun recorded).

## Stop words

- **DONE:** every item in every phase is ticked with rerun proof.
- **BUDGET:** the owner-set cap is reached. No numeric cap is set yet: the default is no new spend
  (CP1 stays on hold), work continues, and usage is reported on the tracking issue.
- **BLOCKED:** no authorized path is left; the report names the gate and who decides it.
- A phase exit is a checkpoint, not a stop. Each phase exit needs one measured DX improvement and
  no DX regression against the baseline below. The Phase 1 exit also needs DX-IMPROVE-1, DX-SHIP-1
  and DX-GATE-1.

## DX baseline (18 November 2026, origin/main 7ec0d099; metrics 1 and 5 at 7e3dfde4)

The machine-readable copy is `scripts/metrics/dx/reports/2026-11-18-baseline.json`; the Phase 0
exit report is `scripts/metrics/dx/reports/2026-11-18-phase-0-exit.json`.

<!-- prettier-ignore -->
| Metric | Baseline | Command | Window |
|---|---|---|---|
| 1. Merge to canary installed on Nodes | 1.87 min median of 3 local build-to-installed runs of `7e3dfde4` (CP1 holds npm canaries, so this is the local-canary path; merge to green CI took a further 7.3 min) | the local-canary path in `scripts/metrics/dx/reports/2026-11-18-baseline.json` (`mergeToCanary.command`) | 18 November, 3 runs |
| 2. PR CI wall time | median 9.9 min, p90 41.2 min (11 successful PR runs) | `gh run list --workflow ci.yml --event pull_request --created 2026-11-11..2026-11-18 --json conclusion,createdAt,updatedAt` (created to last update, successful runs) | 11 to 18 November |
| 3. Local loop time | median 2574 s (2792 s, 2356 s) on a docs and tooling change set with every package in scope | `time pnpm check:changed` | per change set |
| 4. Flaky tests | 0 CI reruns that turned green; 0 quarantined tests recorded | `gh run list --workflow ci.yml --created 2026-11-11..2026-11-18 --json attempt` (runs with attempt > 1) | 11 to 18 November |
| 5. Failed or rolled-back updates | 0 failed or rolled back, 0 dropped Sessions, of 0 updates attempted (no canary newer than 0.1.0-canary.64 exists; 8 of 10 publish runs never started) | `npm view @maiaos/node time --json`, the publish run list and the canary updater's journal on the test Nodes | 11 to 18 November |

## Standing DX track

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| DX-1 | DX-BASE | a dated baseline report lists the five metrics, their commands, the flake and update windows and the commit SHA; metric 1 uses the documented local-canary install while CP1 is blocked | 5 of 5 metrics with a number, command and SHA | a report missing a metric, command or SHA fails its check | — | ticked | `7e3dfde4` (#321) for metrics 2 to 4; `a279bc4f` (#324) for metrics 1 and 5; `dx.mjs check` on the baseline exits 0 | lead, rerun on `5eae5d25` |
| DX-2 | DX-LEAN | a lean-dev check in PR CI: capped test workers, Turbo concurrency 2, ESLint `--cache`, incremental `tsc`, no idle dev servers, affected-only CI, shared pnpm store, documented heap cap | 0 missing defaults; each exception has a reason next to the setting | removing one default fails the check naming it | — | ticked | `6a715170` (#322), CI 44382092972 (A) | CI 44382092972; lead |
| DX-3 | DX-GATE | a report check compares a phase-exit report with the baseline and the last accepted report | 0 unaccepted regressions | a planted regression fails; a missing report fails closed; an owner-accepted exception passes and is named on the tracking issue | DX-BASE | ticked | `7e3dfde4` (#321), CI 44375028838 (A); phase-0 exit report gate exit 0 | CI 44375028838; lead |
| DX-4 | DX-IMPROVE | before and after numbers for one metric, with commands and SHA, rerun by someone other than the builder | at least 1 metric improved at each phase exit | a phase exit without it is refused | DX-BASE, DX-GATE | ticked for Phase 0; Phase 1 open | Phase 0: local loop 2574 → 181 s, PR CI p90 41.2 → 26 min (`reports/2026-11-18-phase-0-exit.json`, `a279bc4f`, #324); `dx.mjs gate` against the baseline exits 0 | lead (the report came from a measurer sub-agent), rerun on `5eae5d25` |
| DX-5 | DX-SHIP | an update to a recorded canary on test Nodes keeps Sessions running; until ZU1a to ZU1e are ticked, the install path used is recorded and zero downtime is not claimed | 0 dropped Sessions per canary | a dropped Session fails the check and adds 1 to metric 5 | ZU1a, ZU1b, ZU1c, ZU1d, ZU1e | open | | |
| DX-4.1 | DX-IMPROVE-1 | PR CI timing over the last 10 successful PR runs, created to last update, plus each required job's duration, from `gh run list` and `gh run view` | p90 at most 15 min and median at most 8 min; no single required job over 10 min | the slowest job is named in the Phase 1 exit report, with a fix PR | DX-BASE | open | | |
| DX-5.1 | DX-SHIP-1 | a merge-to-canary timer and a failed-update counter, recorded per canary release | metric 1 and metric 5 each have a number for every canary release, never "not measurable" | a canary release without both numbers fails the report check | DX-BASE | open | | |
| DX-3.1 | DX-GATE-1 | local loop time (`pnpm check:changed` on the changed packages) recorded per change set, then reported at each phase exit | no regression against the recorded baseline at each phase exit | a phase-exit report whose loop time regressed, or that has no loop time, is refused | DX-BASE, DX-GATE | open | | |

## Phase 0

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| P0-1 | G2 | contract test of the gate's memory floor plus Linux-runner CI; `dev:worktree create` branches from origin/main | refuses below 8 GB; 0 group-writable files in a new worktree | at 7 GB it refuses and shows the number; `MAIA_GATE_MIN_AVAILABLE_GB=0` overrides | — | ticked | `491cb61a` (#323), CI 44383228932 (A) | CI 44383228932; lead |
| P0-2 | C1 | `node scripts/quality/registry-parity.mjs` in PR CI | 100% of request methods have a CLI usage or a written exemption | dropping one usage fails naming the method | — | ticked | `7386c41b` (#317), CI 44362725621 (A) | CI 44362725621; lead |
| P0-3 | DOC | the README-count script in PR CI; the decision log has D-206 to D-227 with real status; stale links point at `ROADMAP.md` | 0 count mismatches; 22 of 22 decisions with status | a README count that differs from the registry fails | — | ticked | `5c81d641` (#319), CI 44374279815 (A) | CI 44374279815; lead |

## Phase 1

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| P1-1 | H1a | registry contract tests; the harness-literal lint; the test-only executor runs a full turn through the CLI | lint at 0; 3 registered executors | a harness-name literal outside `harness/<name>/` and the registry fails the lint | D-229 | ticked | `5eae5d25` (#328), CI 44427016530 (A; every job green except Metrics, whose +2,291 B `@maiaos/node` pack growth from the registry and v086 #329 accepts); 3 registered executors (claude-code, codex-cli, test-echo); the harness-literal lint passes with 0 new findings, baseline 268 → 245 (0 entries is H2) | CI 44427016530; lead, rerun on `5eae5d25` (registry, v086 and host-authority tests 17/17, lint-policy and registry-parity exit 0) |
| P1-2 | H1b | contract tests with the test executor, which has no native steer or fork | 2 of 2 fallbacks taken and shown | an undeclared capability call fails naming the executor and capability | H1a | ticked | `62292624` (#331), CI 44470539739 (A); 2 of 2 fallbacks taken and shown (steer `interrupt-restart`, fork `context-handoff`); a steer on an executor without interrupt fails naming the executor and the capability; D-240 raises the CLI pack envelope to 514 KiB | CI 44470539739; lead, rerun on `62292624` (CLI fork, turn and tree tests 37/37; Node registry, fork, turn and built-CLI echo-executor tests 32/32) |
| P1-3 | H2 | the Claude Code and Codex suites; the harness-literal lint | lint at 0 | a permission mode the harness does not enforce is not offered | H1a | ticked | `25e87402` (#339, protocol executor scope), `983079ad` (#343, clients and Node name the protocol ids), CI 44576746504 (A); the harness-literal lint has 0 findings and no baseline entry; permission modes come from the protocol executor policy, so a mode the harness does not enforce is not offered | CI 44576746504; lead, rerun on `fc75a2aa` (Claude Code, Codex and registry harness suites 332 passed, 4 skipped; ESLint on the harness, executor and command-tree sources exit 0; 0 harness-literal baseline entries) |
| P1-4 | H3 | replay CI and the fixture scan | every registered executor, the test executor included, runs every scenario | an unredacted fixture fails the scan; a missing capability takes the declared fallback | H1b | open | | |
| P1-5 | H7 | the add-a-harness check script in PR CI | 0 missing registration points | a missing point fails for any registered executor | H2, H3 | open | | |
| P1-6 | H6-CLI | CLI contract tests for list, show, two-connection selection and an allowed switch, on two test Nodes | 2 of 2 connections listed and selectable | a refused switch names the missing capability | H1a | ticked | `b4024614e` (#349, #377; CLI tests compile from #422); rerun: CLI 1390 of 1390, Node 5 files 63 of 63, protocol src/connection 57 of 57; 31 of 31 mutations killed, restores sha256-identical; H6 files unchanged to `7fe478dd5`, first green main CI 45157335124 (two-Node built-CLI test in job 137634074504); caveat: the two-Node test runs in CI only, so it is cited, not mutated | reviewer: Fable verifier on `b4024614e` and `7fe478dd5` (not a builder) |
| P1-7 | N1 | CLI tests with one reachable and one unreachable local Node | stale after the 12 s fleet ask deadline | the unreachable Node shows `unknown`; a frozen reading is shown stale | — | ticked | `43d013cd` (#330), CI 44454126097 (A); `maia node list` shows both Nodes, the unreachable one `unknown`, a reading older than 12 s `stale`; B (fleet) proof outstanding | CI 44454126097; lead, rerun on `43d013cd` (CLI remote-node, session, address-space and MCP routing tests 148/148) |
| P1-8 | MEM | forced low-memory fixture plus an event in the monitoring stream | 0 protected turns killed; thresholds are numeric settings | new Sessions or turns are refused naming the threshold | — | ticked | `7fe478dd5` (#357, #367, #418, #446); rerun: Node 17 files 338 passed, protocol src/event 80 of 80, CLI 1391 of 1391 (refusal names node.min_memory_available_percent, exit 75, one request), SDK fleet-events 14 of 14; 26 of 26 mutations killed including the 7 earlier survivors (guard thresholds, composed Node wiring, fleet kind), restores sha256-identical; main CI 45157335124 green | reviewer: Fable verifier on `7fe478dd5` (not a builder) |
| P1-9 | N2 | Linux-runner CI through a non-loopback listener | 0 non-loopback listeners by default | turning reach on without confirmation is refused; a request without credentials is refused | D-230 | ticked | `41f8e17c` (#332, listener and `node.reach.*`), `46282339` (#335, client through reach), CI 44511186313 (A); `reach.integration.test.ts` on the Linux CI job: a default install has 0 non-loopback listeners, `enable --no-input` is refused, a confirmed enable writes a receipt, the CLI suite exits 0 through `127.0.0.2`, and a request with no or a wrong bearer gets `authentication_failed`; D-238, D-239; B (fleet) proof outstanding | CI 44511186313; lead, rerun on `46282339` (reach tests 48/48 with the built-CLI proof) |
| P1-10 | N3 | contract tests: pair, use, revoke | a code works once and expires; 0 credentials in output or logs | an expired or revoked token is refused before any mutation | N2 | ticked | `dcd4f617` (#361); rerun: Fable verifier on `7a921fc8`, mutations of the expiry, revoke and redaction guards killed and restored || reviewer: Fable verifier on `7a921fc8` (not a builder of these slices) |
| P1-11 | N4 | contract test of `session create --node` with a placement preview | 0 automatic placements | a Node without the executor logged in refuses with the reason | N1, H6-CLI | ticked | `bacc77776` (#381); rerun on `06bd86a30`: protocol 1115 of 1115, SDK 412 of 412, CLI 1579 of 1579, Node 6929 passed on the heavy lane (24 failures in three untouched files, all passing on rerun), N4 Node files 73 of 73; KPI: no code reads the preview to choose a Node; a Workspace on zero, several or silent Nodes refuses (`resource_not_found`, `node_ambiguous`, `node_unavailable`) with 0 creates sent; failure path: a Node with the executor signed out refuses the create with `configuration_invalid` in the preview's words and writes no Session; 12 of 12 mutations killed, restores sha256-identical; main CI 45334055380 green on `bacc77776`; caveats: a Workspace on exactly one Node routes to its holder without `--node` (ownership routing, not placement); with no account at all the preview and the create name the sign-in step in different words | reviewer: Fable verifier on `06bd86a30` (not a builder) |
| P1-12 | N5 | contract tests on test Nodes A and B | a dropped Node shows `unknown` within 12 s of the missed ask; 0 events applied twice | a gap is visible; an approval hook payload carries an id and kind, not text | N1, N3, D-228 | ticked | `f17beca5` (#380); rerun: Fable verifier on `7a921fc8`, mutations of the unknown-state timer, dedup and hook payload killed and restored || reviewer: Fable verifier on `7a921fc8` (not a builder of these slices) |
| P1-13 | S6 | H3 steer scenario on Claude Code and Codex plus a contract test | 0 source turns continue after a confirmed fallback | a steer on an idle Session refuses; the fallback asks for confirmation | H1b, D-224 | open | | |
| P1-14 | S7 | contract test of `session.fork` | history equal up to the fork point; 0 changes to the source | a fork at a turn the Session lacks is refused | H1b | ticked | `5c09094b2` (#378, #453); rerun: Node 5 fork files 81 of 81 (fork, fork.integration, turn storage, worktree create.integration, built-CLI echo), protocol 1094 of 1094, SDK 366 of 366, CLI 1416 of 1416; 32 of 32 mutations killed including the 3 earlier survivors (another Session's turn, revision and checkpoint in the confirmation digest), restores sha256-identical; main CI 45203670745 green on `1e825102a` (fork files identical); caveat: the SDK call-entry mutation is caught by the type check only | reviewer: Fable verifier on `5c09094b2` (not a builder) |
| P1-15 | S8 | contract test of attachments on `turn.send` | 0 bytes uploaded for a refused file | an oversize or disallowed file is refused before upload | H1a | open | | |
| P1-16 | QCAN | contract test with a deterministic dispatch race | 0 cancelled messages start; 0 run twice | a cancel that loses the race is reported as already dispatched | — | open | | |
| P1-17 | S1-SAFE | the S1 cases plus the new cases on two deterministic test Nodes | 0 Sessions in two places; 0 duplicates on retry | a dirty worktree refuses or carries as declared; a failure between create and archive leaves the source intact | S1 | ticked | `71828ddc` (#379); rerun: Fable verifier on `4cf409a9`, CLI 1336 of 1336, SDK session-creation 10 of 10, Node worktree 38 of 38 with real Git; 15 of 15 mutations of the start, archive, retry and dirty-worktree guards killed and restored; caveat: the two test Nodes are in-process fakes of the Node operations, and the kill-between and summary-declared cases live in the CLI suite only | reviewer: Fable verifier on `4cf409a9` (not a builder of this slice) |
| P1-18 | D8-RT | contract tests | 0 writes outside the worktree; 1 of 1 dirty files kept after handoff | a changed setup script does not run until confirmed | S7 | open | | |
| P1-19 | A7 | contract test on two test Nodes: a Claude Code parent spawns a Codex child | 1 child result returns; 0 children running after the parent's cancel | a child with a wider permission mode than its parent is refused | H1a, N4 | open | | |
| P1-20 | CAP | contract test of depth, fan-out and concurrency caps across Nodes | defaults depth 3, fan-out 8 | the next child past a cap is refused naming it; raising a cap needs confirmation | A7 | open | | |
| P1-21 | D-SPAWN | contract test on two test Nodes with a dropped destination | 0 children assumed cancelled without a reply | grants wider than the parent's or the destination's are refused; a partition leaves a visible orphan | A7, D-236 | open | | |
| P1-22 | X2a | CLI and MCP contract tests: the test executor plus one declared command on Claude Code and one on Codex | 0 undeclared commands run | an undeclared command is refused by name; a bot's mutating command returns a preview | H1a, A7, D-235 | open | | |
| P1-23 | X2b | contract test: a Claude Code parent spawns a Codex child with a goal | 0 lines marked done by the child alone; 1 stored goal after restart | a budget hit stops the child; a disagreeing native goal command is not authority | H1a, A7, D-235 | open | | |
| P1-24 | B2 | registry test in PR CI | 100% of request methods with a feature entry; current projections unchanged | a method with no feature entry fails | — | ticked | `06bd86a30` (#369); rerun on origin/main `06bd86a30`: `feature/registry.test.ts` green (PR CI 45338176998), protocol 1115 of 1115, SDK 412 of 412, CLI 1579 of 1579, registry parity 0 findings; 252 of 252 methods described (36 features, 41 handlers); projections dumped on first parent `bacc77776` and on the merge are identical (agent exposure for 252 methods, agent operation IDs, 54 coordinator tools, worker tools per role, CLI inventory byte-identical at 290 cases, paired role sets 157/76); failure path: removing the `hold.list` entry fails the registry test naming it; 12 of 15 mutations killed, survivors are a paired flip on a method the test does not name and an unsupported-to-human-only flip (follow-up: pin the full paired set), restores sha256-identical | reviewer: Fable verifier on `06bd86a30` (not a builder) |
| P1-25 | B1 | MCP parity check in PR CI | 100% of MCP-exposed operations have a tool and a call | a missing tool or call fails naming the operation | B2, C1 | open | | |
| P1-26 | B3 | contract test with a bot token | 0 tools outside the bot's role | a mutation tool returns a preview, not a receipt; a revoked token is refused | N3, B1, D-231 | open | | |
| P1-27 | IN1 | CLI test on two test Nodes | 0 items of another principal shown | an approval on Node B is answered from `maia inbox` with the receipt on B; a settled item leaves the list | N5 | ticked | `89fd26ec0` (#424); rerun on `89fd26ec0` (heavy lane): protocol 1126 of 1126, SDK 417 of 417, CLI 1590 of 1590, Node inbox, approval and migration set 422 passed; verifier rig of the real CLI over two whole in-process Nodes: 0 of 2 other-principal items listed, `show` and `respond` on them refused `resource_not_found` with 0 receipts; Node B's approval answered from `maia inbox approve` with 1 `inbox.respond` receipt on B and 0 on A; the settled item leaves the open list; a new key is refused `approval_closed`, the same key returns the first receipt; v095 is entry 95 of 95; 19 of 21 mutations killed (survivors: `paired` flag of `inbox.respond`, second operator guard in `executeInboxRequest`), restores sha256-identical; caveats: the repo CLI test uses stand-in Nodes (the two-Node proof is the verifier rig, follow-up to land it), the SSH hop is stubbed, other-principal rows made in storage | reviewer: Fable verifier on `89fd26ec0` (not a builder) |
| P1-28 | B4 | contract test: a bot proposes `session archive`, a person confirms | 0 bot confirm grants; the receipt names both | a bot confirm attempt is refused; a wider bot permission mode is refused | B3, IN1 | open | | |
| P1-29 | B5 | contract test of signed inbound triggers | 1 fire per valid call; 4 of 4 bad calls refused | a replay, a bad signature, an outside caller and a call over the rate cap are refused | A1, D-232 | open | | |
| P1-30 | B6 | end-to-end test with an MCP client stub against a test Node | 5 of 5 recipe steps pass | the confirmation step returns a preview, not a receipt | B3, B4 | open | | |
| P1-31 | B7 | CLI qualification log at the recorded commit | 100% of listed leaves have a CLI test and current help | a listed leaf without a test fails | C1 | open | | |
| P1-32 | AUTH | contract tests, each failing without its fix | 0 cross-principal items; 0 bot confirms accepted | an expired credential, a revoked credential and a bot confirm are refused | N3, IN1, B4, B5 | open | | |
| P1-33 | PR1 | contract tests on recorded GitHub API fixtures; `connection` create, show and revoke | 1 wake per event; 0 Maia commands open a PR | a comment from an author off the allow list does not wake the Session | D-233 | open | | |
| P1-34 | A6 | deterministic-clock tests for each schedule kind | catch-up at most the bounded count; 0 duplicate runs | a still-running job is skipped after restart; a changed precheck waits for confirmation | A1, N4 | open | | |
| P1-35 | SEC | contract test plus a hook-payload assertion | 0 secret values in cards, events, hooks or transcripts | an inbox answer that contains a value is refused | IN1 | open | | |
| P1-36 | X1 | contract test on two test Nodes | 1 receipt per Node per apply; rollback restores the previous digest | a tampered digest is drift and not used; edits on two Nodes show a conflict | N1, N3, D-234 | open | | |
| P1-37 | ZU1a | Linux-runner upgrade suite with a live dummy Session | 1 queued message and 1 open approval survive the restart | a restart that drops the Session fails the suite | — | open | | |
| P1-38 | ZU1b | upgrade suite | idle wait at most 10 minutes; background stop at 30 minutes with a note; 0 turns run twice | a background job stopped by the cap is not restarted twice | ZU1a | open | | |
| P1-39 | ZU1c | crash-loop test | rollback after 3 crashes in 10 minutes; 0 writes dropped | a write after the backup appears in the recovery report | — | open | | |
| P1-40 | ZU1d | kill test | at most 3 automatic resumes per Session per hour | a fourth crash does not resume; an intervening write or a Session waiting on a person does not resume | — | ticked | `14a13955` (#373); rerun: Fable verifier on `7a921fc8`, mutations killed and restored; caveat: the kill test reopens the database in-process, not an OS kill || reviewer: Fable verifier on `7a921fc8` (not a builder of these slices) |
| P1-41 | ZU1e | contract test across two protocol versions | 0 writes before an incompatible version is refused | an incompatible version is refused with an update prompt | — | open | | |
| P1-42 | U1-CLI | CLI tests on a test Node; Linux-runner and macOS proofs | pause stops 1 of 1 next update; 1 receipt per rollback | a rollback without confirmation is refused | N1 | ticked | `ea1901c96` (#375); rerun on `231f75a15`: protocol 1106 of 1106, SDK 372 of 372, CLI 1562 of 1562, Node updater files 217 of 217; 32 of 35 mutations killed (30 of 31 in the named guards), restores sha256-identical; main CI 45291167448 green on the Linux runner; caveat: proof A only, the macOS proof B stays outstanding under P1-44 (D-297); survivors change no behaviour (operation name not in the preview digest, an unreachable second operator check, handler credential wiring behind the transport refusal) | reviewer: Fable verifier on `231f75a15` (not a builder) |
| P1-43 | GEN | the denylist check in CI, pre-push and pre-publish; its terms come from the Actions secret `MAIA_GEN_DENYLIST`, one term per line, matched case-insensitively | 0 matches; the log shows file and line only, never the term | a planted fixture with a fake term from the secret fails; a missing or empty secret fails closed and reports unverified | — | ticked | `319aec0f` (#325), `00abf56d` (#327); with the owner's secret set, Genericity 44511186214 on `46282339`: the planted-fixture self-test matched and the scan found 0 matches; the empty-secret path reports unverified (#325 tests; every run before the secret existed) | Genericity 44511186214; lead, genericity tests 20/20 on `00abf56d` |
| P1-44 | PROOF-SPLIT | the tracking issue has an A proof and a B proof for every Phase 1 item, or an owner-accepted exemption | 100% of Phase 1 items with both proofs or an exemption | an item with one proof and no exemption blocks the exit | every Phase 1 item | open | | |
| P1-45 | EXIT | every Phase 0 and Phase 1 item ticked at one recorded commit, with B7, green PR CI, roadmap rows current, both proofs, a Phase 1 DX-IMPROVE, a green DX-GATE, DX-SHIP and a generic multi-Node soak summary | 0 open Phase 0 or Phase 1 items | any open item or a release-blocking gap refuses the exit | every Phase 0 and Phase 1 item | open | | |
| P1-46 | DRIFT | contract test on a recorded replay set of on-goal, drifting, stalled and waiting Sessions | detected within 5 minutes; at most 5% false alarms on the replay set | an on-goal Session raises no drift item; payloads carry ids and kinds only; a pause without confirmation is refused | N5, IN1, X2b | open | | |

## Public docs

Slices DOCS-1a to DOCS-1e in [`ROADMAP.md`](../ROADMAP.md). DOCS-1 starts right after the current H2
slice, before the remaining H2 slices, CFG-1 and CLI-1 (owner, 19 November).

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| DC-1 | DOCS-1a | `documentation-contract.mjs` in PR CI, a test per rule | 100% of pages pass; `nav.json` and pages agree both ways | a planted import, raw HTML, absolute link, bad description or denylisted name fails naming file, line and rule | GEN | ticked | `e66fc8f4` (#341), CI 44561070077; `documentation-contract.mjs` runs in `check:static` and `lint`, with a test per rule | CI 44561070077; lead, rerun on `fc75a2aa` (contract exits 0 on `docs/`; contract tests 42/42, one failing case per rule) |
| DC-2 | DOCS-1b | docs contract check plus repository link check | 0 pages outside the layout; 0 broken links to a moved page | a link to an old path fails naming source and target | DC-1 | ticked | `b03ed18f` (#345), CI 44589264507; every page sits in `index.mdx`, `<section>/<slug>.mdx` or `assets/`; the repository link check fails a link to a moved page, naming the source line and the target | CI 44589264507; lead, rerun on `fc75a2aa` (contract and link check exit 0; contract tests 42/42, including 7 link-check tests) |
| DC-3 | DOCS-1c | changelog check in PR CI plus a release-job render test | 1 heading and 1 release with the same version per canary since DOCS-1 | a malformed heading or an unmatched heading or release fails naming the version | DC-1 | open | | |
| DC-4 | DOCS-1d | release job builds the docs bundle twice and checks every asset against the index | docs reproducible from a tag; 100% of assets in the index with SHA-256 | a missing asset or byte difference fails before publish | DC-2, DC-3 | open | | |
| DC-5 | DOCS-1e | the docs site's reusable lint workflow in PR CI | 0 rules checked only locally; 0 components outside the allow-list | a component outside the allow-list fails naming it | DC-1, the docs site | blocked (the docs site) | | |
| DC-6 | DOCS-1 exit | DC-1 to DC-4 green on one recorded commit and one canary | 100% of pages pass; changelog entry and matching release for every canary since DOCS-1; docs build reproducible from a tag | any of DC-1 to DC-4 red keeps this open | DC-1 to DC-4, CP1 for a real canary | open | | |

## Settings and CLI surface

Slices CFG-1 and CLI-1 in [`ROADMAP.md`](../ROADMAP.md), after H2. These rows stay open until the
owner adds them to a phase.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| SC-1 | CFG-1a | config schema tests | 100% of keys typed with default and range; 1 schema source | an unknown or invalid key fails at start naming `table.key` and the line | — | ticked | `fc75a2aa` (#346), CI 44600726651; `maiaConfigSchema` in `@maiaos/agent` is the one source for `config.toml`; every key is typed with a range and a default (`agent.model` and `agent.thinking` default to unset, so the agent chooses); an unknown or invalid key fails at start as `file:line: table.key: expected ...` | CI 44600726651; lead, rerun on `fc75a2aa` (agent suite 120/120) |
| SC-2 | CFG-1b | contract tests per moved key and alias | at most 5 user-facing env vars; 0 required | env alias used for one canary with one warning, then ignored | CFG-1a | open | | |
| SC-3 | CFG-1c | Desktop and CLI profile contract tests | 1 profile setting across clients | removed variable warns and the shared profile is used | CFG-1a | open | | |
| SC-4 | CFG-1d | release-build environment-read scan in `publish.yml` | 0 test-switch reads in release artifacts | a planted read fails naming the file | — | open | | |
| SC-5 | CFG-1e | private-names check plus setting-name lint | 0 setting names with a third-party name | a planted name fails the lint | H2, GEN | open | | |
| SC-6 | CFG-1f | contract tests through a test proxy with a self-signed CA | 100% of outbound calls honor proxy and CA; 4 of 4 settings documented | missing CA fails naming the CA setting | CFG-1a | open | | |
| SC-7 | CFG-1g | docs-parity check regenerating `docs/reference/config.md` from `config-schema.json` | 100% of settings documented; 0 undocumented env reads; the asset (`maia.reference/v1`, SHA-256, in the index) on the first canary after CFG-1g | a new env read without a registry entry fails; a stale page fails naming the key | CFG-1a, DC-4 | open | | |
| SC-8 | CLI-1a | `cli-grammar.mjs` in PR CI | 0 findings | a second spelling of a concept fails naming both | — | open | | |
| SC-9 | CLI-1b | contract tests per two-phase leaf | 28 of 28 accept `--dry-run`, `--confirm-stdin`, `--yes` | `--no-input` without confirmation exits 64 naming the flags | — | open | | |
| SC-10 | CLI-1c | `--json` smoke per leaf | 100% of leaves, named exceptions only | non-JSON output under `--json` fails | — | open | | |
| SC-11 | CLI-1d | harness-literal lint over the command tree | 0 harness literals in the grammar | an unknown id exits 64 listing registered ids | H2, CLI-1a | open | | |
| SC-12 | CLI-1e | contract tests per new command | 5 of 5 added and qualified | `maia update` on a busy Node exits 75 per policy | CFG-1f, CFG-1g | open | | |
| SC-13 | CLI-1f | tree-wide test with stdin closed | 100% of leaves never prompt; 0 undocumented exit codes | a prompting leaf fails naming it | CLI-1b | open | | |
| SC-14 | CLI-1g | CLI docs-parity check regenerating `docs/reference/cli.md` from `cli-help.json` | 100% of usages documented; 0 drift; the asset (`maia.reference/v1`, SHA-256, in the index) on the first canary after CLI-1g | an unregenerated usage fails naming it | CLI-1a, DC-4 | open | | |
| SC-15 | CLI-1h | tree test of `--help` on every usage | 100% of usages include usage, flags, examples and exit codes | a command or subcommand that lacks help or an example fails naming it | CLI-1g | open | | |
| SC-16 | CLI-1i | tree test comparing `--help --json` with `cli-help.json` | 100% of usages; 0 drift | a mismatch fails naming the usage and the field | CLI-1c, CLI-1g | open | | |
| SC-17 | CLI-1j | contract test of `maia help agents` and `--json`, plus a CI drift check | 1 guide; 0 drift; `--json` validates against `maia.reference/v1` | a planted missing command or stale flag fails naming it | CLI-1g, CLI-1h, CLI-1i | open | | |

## Goal commands

Slices GOAL-1a to GOAL-1k in [`ROADMAP.md`](../ROADMAP.md), after CLI-1. These rows stay open until
the owner adds them to a phase. This ledger extends X2b; it does not replace P1-23.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| GL-1 | GOAL-1a | CLI contract tests per leaf plus a UI parity check | 5 of 5 verbs on CLI and app UI; 100% of those leaves accept `--json` | a verb on one surface only fails naming it | X2b, CLI-1b, CLI-1c, D-248 | open | | |
| GL-2 | GOAL-1b | contract test on a running Session: mid-turn update, failed apply, log inspection | 1 Session id unchanged; 0 history dropped; 1 goal-change event; 1 failed apply restores the previous digest | a separate clear, a restart, a dropped history item, no goal after failure, or two events for one update fails | GOAL-1a, X2b | open | | |
| GL-3 | GOAL-1c | CLI contract tests for `--dry-run`, confirmation and `--yes` | 1 preview with 0 writes; 1 apply after `--yes`; 0 applies under `--no-input` without confirmation | `--no-input` without confirmation exits 64; a dry-run write fails | GOAL-1a, CLI-1b | open | | |
| GL-4 | GOAL-1d | contract test: three applies, history, rollback to version 1, refused missing version | 3 versions listed; rollback restores version-1 digest; 1 Session id unchanged | a missing version is refused; a restarting rollback fails | GOAL-1b | open | | |
| GL-5 | GOAL-1e | contract tests for default editor, `-f`, stdin, section append and replace, and a long-goal fixture | 5 of 5 input paths; 1 append and 1 replace; a fixture of at least 100 KiB applies | a missing section name is refused; a rejected or unattached long goal fails | GOAL-1b | open | | |
| GL-6 | GOAL-1f | contract test: manager update without propagate, with propagate to two children, and one child-only update | 0 children changed without the option; 2 of 2 with it; 3 events when propagated; 0 restarts | a propagate without confirmation is refused; a failed child rolls back and is named | GOAL-1b, A7 | open | | |
| GL-7 | GOAL-1g | contract test: `new --template` for each built-in, plus flags and prompts | 6 of 6 templates render all 7 sections; 1 flag-filled and 1 prompted set | a missing variable under `--no-input` exits 64; a built-in missing a section fails naming it | GOAL-1a | open | | |
| GL-8 | GOAL-1h | contract tests for list, show, save, edit, and a two-Node sync | 4 of 4 commands; 2 of 2 folders sync; 0 new hosted services | a save into the saved-goals folder fails naming the path class; a silent overwrite fails | GOAL-1g, N1 | open | | |
| GL-9 | GOAL-1i | contract tests: lint on a complete template, lint missing each of three sections, and a rebase | 0 findings on a complete fixture; 3 of 3 missing sections named; 1 rebase keeps the Session id | an apply of a lint failure without override is refused; a rebase that needs a manual clear fails | GOAL-1c, GOAL-1g, GOAL-1h | open | | |
| GL-10 | GOAL-1j | CLI and UI parity tests for save, list, show, rename and delete, plus search, tags, last-used, versioning and two-Node sync | 5 of 5 commands on CLI and app UI; 1 search and 1 tag filter; last-used set on use; 2 of 2 folders sync | a save into the templates folder fails naming the path class; a delete without confirmation is refused | GOAL-1a, N1 | open | | |
| GL-11 | GOAL-1k | contract tests: use with editor, `--yes`, `--set`, replacing an active goal, and a failed apply | 1 preview then 1 apply; 0 editor opens under `--set`; 1 Session id unchanged; 1 failed apply restores the previous digest | `--no-input` without confirmation or `--set` exits 64; a manual clear or unknown `--set` key is refused | GOAL-1b, GOAL-1c, GOAL-1j | open | | |

### Dogfood row C: GOAL-1a and GOAL-1b minimal

The dogfood cut of GOAL-1a (set, show, update and clear only) and GOAL-1b. History and app UI
parity stay in GL-1 and GL-4, after the dogfood.

<!-- prettier-ignore -->
| ID | Check | KPI target | State | Proof | Rerun by |
|---|---|---|---|---|---|
| C1 | `pnpm --filter @maiaos/protocol test` and `pnpm --filter @maiaos/sdk test` (goal contract and SDK tests) | 4 of 4 operations with typed errors; exit 0 | ticked | `df12ffca` (#398); main CI 45108896521 green; rerun: lead on the heavy lane, branch merged with main `71828ddc7`: protocol 1057 of 1057, SDK 358 of 358 | lead (verifier, not a builder) |
| C2 | `services/node` goal store and v090 tests: stored per Session, `goal.changed`, reopened database | 1 event per change; goal kept across a reopen; exit 0 | ticked | `df12ffca` (#398); main CI 45108896521 green; rerun: lead on the heavy lane, branch merged with main `71828ddc7`: Node goal store, v090 and database reopen tests, 567 of 567 (2 skipped) | lead (verifier, not a builder) |
| C3 | goal mutation tests: atomic update, Session and turns unchanged, stale revision refused | 1 winner of 2 concurrent updates; 0 turns dropped; exit 0 | ticked | `df12ffca` (#398); main CI 45108896521 green; rerun: lead on the heavy lane, branch merged with main `71828ddc7`: goal mutation tests, 1 winner of 2 concurrent updates, Session and turns unchanged | lead (verifier, not a builder) |
| C4 | scheduler, Claude Code and Codex Session goal-delivery tests | the goal block on the next turn for both executors; exit 0 | ticked | `df12ffca` (#398); main CI 45108896521 green; rerun: lead on the heavy lane, branch merged with main `71828ddc7`: scheduler, Claude Code and Codex executor-runtime goal-delivery tests pass | lead (verifier, not a builder) |
| C5 | `pnpm --filter @maiaos/cli test` goal leaves, registry parity and CLI grammar | 4 of 4 leaves with `--json`; text from a file or stdin, 0 prompts; help budget test green | ticked | `df12ffca` (#398); main CI 45108896521 green; rerun: lead on the heavy lane, branch merged with main `71828ddc7`: CLI 1367 of 1367, registry parity 0 findings, CLI grammar 0, help budget test green (D-285) | lead (verifier, not a builder) |
| C6 | contract note in the dogfood brief; PR squash-merged green, branch deleted | 1 merged PR | ticked | `df12ffca` (#398) squash-merged with all 17 PR checks green (run 45106465380), branch deleted; contract under Contracts in the dogfood brief (22 and 23 Nov) | lead (verifier, not a builder) |

## Skills CLI

Slices SKL-1a to SKL-1e in [`ROADMAP.md`](../ROADMAP.md), after GOAL-1. These rows stay open until
the owner adds them to a phase. This ledger extends X1 (P1-36); it does not replace it.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| SK-1 | SKL-1a | contract tests against a stub of the open skills CLI, plus a one-backend source check | 5 of 5 commands; 100% of install, update and list calls go through the open skills CLI; 1 outdated report | a path that bypasses the open skills CLI fails naming it; a missing backend is refused | CLI-1b, CLI-1c, D-249 | open | | |
| SK-2 | SKL-1b | `maia skills install maia` on a clean fixture plus a CI drift check | 1 command install; 0 drift; 4 of 4 topics covered | a planted flag missing from the skill fails naming the command | SKL-1a, CLI-1g, CFG-1g, GOAL-1a | open | | |
| SK-3 | SKL-1c | contract tests for `off`, `notify` and `auto` at global and per-skill scope | 3 of 3 modes; 1 per-skill override wins | `off` still updating fails; `notify` that writes an update fails; an unknown mode is refused | SKL-1a | open | | |
| SK-4 | SKL-1d | contract test on two test Nodes: sync on, one override, and a conflict | 1 receipt per Node per sync; 1 override kept local; 0 silent overwrites | sync off writes 0 remote changes; a conflict is not silently overwritten | SKL-1a, X1, N1 | open | | |
| SK-5 | SKL-1e | CLI and UI parity tests for every skills operation | 100% of skills operations on CLI and app UI | an operation on one surface only fails naming it | SKL-1a, SKL-1c, SKL-1d | open | | |

## Experience benchmarks

Slices AX-1a to AX-1g in [`ROADMAP.md`](../ROADMAP.md), after CLI-1. These rows stay open until the
owner adds them to a phase.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| EX-1 | AX-1a | `pnpm bench:lint` | 28 stories with verifiers | a story without a verifier fails the lint | SC-14 | open | | |
| EX-2 | AX-1b | Maia adapter contract test | green for every supported verb | an unsupported verb returns `unsupported` | EX-1 | open | | |
| EX-3 | AX-1c | collector schema test | every run validates against `maia.bench/v1` | a run without a verifier result is invalid | EX-2 | open | | |
| EX-4 | AX-1d | fault self-tests | 5 of 5 faults prove they fired | a fault with no effect fails naming it | EX-2 | open | | |
| EX-5 | AX-1e | secret scan over trace JSONL; the driver is given `maia help agents` with the public docs | 0 secret values; prompt text as hashes only | a planted secret fails the scan | EX-3, DC-6, SC-17 | open | | |
| EX-6 | AX-1f | rubric scripts on the JSON-scripting and bad-input stories, plus a parse of `--help --json` and `maia help agents --json` against `cli-help.json` | 2 of 2 rubrics by script; 0 drift against the help asset | an unparseable output scores 0 and is listed; a help-json mismatch is listed | EX-3, SC-16, SC-17 | open | | |
| EX-7 | AX-1g | nightly canary job with a seeded 15% slowdown | the slowdown fails; a clean canary passes | the seeded slowdown fails naming story and metric | EX-3, EX-4, DC-4 | open | | |
| EX-8 | AX-1 targets | bench report on two consecutive canaries | the seven first targets in ROADMAP AX-1 hold | any target missed keeps this open | EX-7 | open | | |

## Agent work board

Slices BRD-1a to BRD-1m in [`ROADMAP.md`](../ROADMAP.md), after AX-1. These rows stay open until the
owner adds them to a phase.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| BR-1 | BRD-1a | protocol contract tests plus a Run ledger migration test | 100% of existing ledger tasks readable; 0 unbounded fields | an oversize message is refused naming the limit | H2, D-243 | open | | |
| BR-2 | BRD-1b | claim race test, 1,000 iterations on two test Nodes | 1 winner per task, 1,000 of 1,000; expired lease readies in ≤ 1 s | a settle from a lost claim is refused with `claim_lost` | BRD-1a | open | | |
| BR-3 | BRD-1c | 20-task plan contract tests | dependents ready ≤ 1 s; rerun with same key creates 0 | a cycle or unknown key is refused before any create | BRD-1b | open | | |
| BR-4 | BRD-1d | label filter and compare-and-set tests | 100% of list, read, wait take the filters | a stale `--if` write is refused | BRD-1a | open | | |
| BR-5 | BRD-1e | schema contract tests | 100% of data validated; 0 edits to a registered version | invalid data is refused naming the field | BRD-1a | open | | |
| BR-6 | BRD-1f | reconnect test, 100 reconnects | 0 missed or duplicated events; wait ≤ 1 s | a timed-out wait exits with the documented code and a resume cursor | BRD-1a, N5 | open | | |
| BR-7 | BRD-1g | hold-to-inbox CLI test on two test Nodes | 1 inbox item per hold; 0 bot unblocks | an unblock without manage rights is refused | BRD-1b, IN1, B4 | open | | |
| BR-8 | BRD-1h | goal fan-out contract test on two Nodes | 3 of 3 DoD lines tick from task results; 1 drift item on a stalled claim | a claim past CAP is refused naming the cap | BRD-1b, X2b, DRIFT, CAP | open | | |
| BR-9 | BRD-1i | worker-pool end-to-end test, 8 tasks, 2 Nodes, 2 executors | 8 of 8 settled; 0 run twice; 0 orphan Sessions | a dropped Node releases its task within one lease | BRD-1b, N4, A7 | open | | |
| BR-10 | BRD-1j | trigger and schedule tests on a deterministic clock | 1 fire per event; 0 duplicates across restart; follow-up ≤ 5 s late | a trigger without read access does not fire | BRD-1f, A6, B5 | open | | |
| BR-11 | BRD-1k | PR fixture-host contract test | 100% of check failures posted within one poll | a link without the Connection is refused | BRD-1e, PR1 | open | | |
| BR-12 | BRD-1l | authorization contract tests | 0 reads outside a grant; 100% of planted secrets refused | a revoked grant is refused before any write | BRD-1a, B3, N3, SEC, AUTH | open | | |
| BR-13 | BRD-1m | CLI tests, MCP parity, per-executor end-to-end | 100% of operations on CLI and MCP; each executor completes 1 task | a missing projection fails parity | BRD-1b, BRD-1f, B1, CLI-1g | open | | |

## Image, restore and idle wake

Slices IMG-1, REC-1 and SLEEP-1 in [`ROADMAP.md`](../ROADMAP.md), after BRD-1. These rows stay open
until the owner adds them to a phase.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| IR-1 | IMG-1a | image-build job in PR CI and on the canary tag | 1 image digest per canary in the release assets | a build that needs a secret or a file outside the context fails naming the path | — | open | | |
| IR-2 | IMG-1b | contract test: start the image and probe health | ready within 30 s; 0 content fields | a body with a Session id or prompt fails naming the field | IMG-1a | open | | |
| IR-3 | IMG-1c | docs-parity smoke of the documented start command | 1 command; version equals the tag | a missing volume or a wrong tag fails naming the gap | IMG-1b, DOCS-1a | open | | |
| IR-4 | IMG-1d | release image filesystem and history scan | 0 secrets, 0 credential values | a planted credential file fails naming the path, never the value | IMG-1a, CFG-1d | open | | |
| IR-5 | REC-1a | snapshot create and restore-preview contract test | 1 digest; preview writes 0 bytes | a truncated file fails the preview naming the digest | ZU1c | open | | |
| IR-6 | REC-1b | snapshot, restore onto a fresh Node, compare | 1 matching digest; 2 Sessions and 1 approval restored; 0 turns replayed | a digest mismatch or a live Session refuses naming the reason | REC-1a | open | | |
| IR-7 | REC-1c | CI restore drill on the Linux runner | 1 green drill per canary; within 15 min on the fixture | a failed step fails the job naming it | REC-1b, DOCS-1a | open | | |
| IR-8 | SLEEP-1a | idle-stop contract test with a 2 s setting | 1 stopped-idle Session; 0 in-flight turns cut | a stop during a turn is delayed or refused naming the state | A2 | open | | |
| IR-9 | SLEEP-1b | wake tests for a message, a due schedule and a signed trigger | 3 of 3 resume 1 Session id; 0 lost messages; within 10 s | a wake while running is a no-op with a receipt | SLEEP-1a, A6, B5 | open | | |

## Additional agent CLI executors

Slices PRV-1a to PRV-1r in [`ROADMAP.md`](../ROADMAP.md), after SLEEP-1. These rows stay open
until the owner adds them to a phase.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| PV-1 | PRV-1a | conformance suite in PR CI on a Maia-owned stub adapter and a Maia-owned ACP stub | 9 of 9 H3 scenarios or a declared fallback; 0 UI or policy branches on an id | a missing capability without a fallback fails naming the executor and the capability | H7 | open | | |
| PV-2 | PRV-1b | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-3 | PRV-1c | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-4 | PRV-1d | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-5 | PRV-1e | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-6 | PRV-1f | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-7 | PRV-1g | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-8 | PRV-1h | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-9 | PRV-1i | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-10 | PRV-1j | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-11 | PRV-1k | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-12 | PRV-1l | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-13 | PRV-1m | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-14 | PRV-1n | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-15 | PRV-1o | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-16 | PRV-1p | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-17 | PRV-1q | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |
| PV-18 | PRV-1r | H3 or fallbacks, add-a-harness check, one Session turn | 9 of 9 or a declared fallback; 0 UI or policy branches on the id | a missing binary reports unavailable with the reason | PRV-1a, H7 | open | | |

## Provider accounts and agent CLI lifecycle

Slices PVL-1a to PVL-1l in [`ROADMAP.md`](../ROADMAP.md) (D-264), proposed as the first headless
track of Phase 2. These rows stay open until the owner adds them to a phase; PVL-1a and PVL-1b may
start in parallel with the Phase 1 tail once their Depends are done.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| PL-1 | PVL-1a | provider-plugin conformance suite on a Maia-owned stub provider; harness-literal lint | 7 of 7 declared steps pass; 0 branches on a provider id | a manifest missing a step or an integrity check is refused at load naming the step | H7 | open | | |
| PL-2 | PVL-1b | Node, SDK and CLI contract tests for account add, list, show and remove, with a planted-secret scan | 3 of 3 accounts listed; 0 secret values in output, events, hooks, receipts or logs | removing an account a running Session uses is refused naming the Session | SEC, N3, PVL-1a | open | | |
| PL-3 | PVL-1c | end-to-end connect on two test Nodes by API key and by device-code login, then one Session turn | 2 of 2 methods within 120 s; 0 credential values in transcript, logs or events | an expired or denied code leaves 0 partial accounts | PVL-1a, PVL-1b | open | | |
| PL-4 | PVL-1d | two concurrent Sessions on two accounts of one provider, each reading the other's profile | 0 cross-account reads; 0 shared profile paths | the cross-account read is refused by the sandbox naming the account | PVL-1b, D8-RT | open | | |
| PL-5 | PVL-1e | deterministic-clock routing test with a limit signal on one account | failover on the next turn; 0 turns lost or run twice; 0 mid-turn switches | all accounts limited queues the turn with the earliest reset; a pinned Session is never moved | PVL-1b, PVL-1d, QCAN | open | | |
| PL-6 | PVL-1f | `maia runtime plan` and `apply` on two test Nodes with a two-revision document; config schema tests | 1 preview with 0 writes; 1 receipt per Node per apply | an unknown runtime id fails at start naming `runtimes.key`; a tampered digest is refused | CFG-1a, X1, PVL-1a | open | | |
| PL-7 | PVL-1g | clean Linux runner container: pair, then `maia executors list --json` and `maia runtime status --json` | 2 of 2 runtimes healthy within 10 min; 0 executors listed before health passes | a failed install names the runtime and reason, retries at most 3 times, other runtimes stay usable | PVL-1f, N3 | open | | |
| PL-8 | PVL-1h | upgrade suite with a stub registry (6-day, 8-day and failing 8-day versions) and a live dummy Session | 0 installs younger than 7 days; rollback within 60 s; 0 dropped Sessions | a failed probe rolls back and blocks the version on that Node until a person clears it | PVL-1g, ZU1a, ZU1c | open | | |
| PL-9 | PVL-1i | 4 planted drifts on two test Nodes with a test clock; hook-payload assertion | 4 of 4 within 1 probe interval; 1 event per drift; 0 silent repairs | with repair off a drift is reported and left; payloads carry id and kind only | PVL-1g, N5 | open | | |
| PL-10 | PVL-1j | `maia provider import --dry-run` then `import` on a fixture home with 2 valid and 1 broken profile | 2 of 2 imported with 0 re-logins; 1 skip entry; 0 writes on dry-run | an unreadable credential is skipped, never copied in plain text | PVL-1b, PVL-1d | open | | |
| PL-11 | PVL-1k | a second stub provider shipped only as a plugin: account add, apply, one turn on each of two Nodes; diff over `services/node/src` | 0 Node source files changed; 1 turn per Node within 15 min | a plugin failing PVL-1a conformance is refused and installed nowhere | PVL-1a, PVL-1c, PVL-1g | open | | |
| PL-12 | PVL-1l | `registry-parity.mjs`, an MCP contract test with a bot principal, `documentation-contract.mjs` on the new page | 100% of new operations with SDK and CLI; 0 bot confirmations accepted | a new operation without a CLI usage or exemption fails naming it | PVL-1b, PVL-1e, PVL-1f, PVL-1i, B3, C1 | open | | |

## Import from other apps

Slices IMP-1a to IMP-1d in [`ROADMAP.md`](../ROADMAP.md), after PRV-1. These rows stay open
until the owner adds them to a phase.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| IM-1 | IMP-1a | dry-run, apply, re-import, rollback, and planted-secret contract tests | 0 dry-run writes; 100% counts and hashes; 0 duplicates; rollback restores digest 1; 0 secret values | a planted secret fails naming the field; a skip without a reason fails | CLI-1b, CLI-1c | open | | |
| IM-2 | IMP-1b | fixture import of the first desktop chat app, plus the docs page | 100% of importable fixture items match counts and hashes; 1 skip report | a live data directory used as the fixture fails naming the path class | IMP-1a | open | | |
| IM-3 | IMP-1c | fixture import of the second desktop chat app, plus the docs page | 100% of importable fixture items match counts and hashes; 1 skip report | a present archive or local directory omitted from the report fails | IMP-1a | open | | |
| IM-4 | IMP-1d | fixture import of a session-manager app data directory, plus the docs page | 100% of importable threads and messages match counts and hashes; 1 skip report | a live locked store is refused; a secret in plain text fails naming the field | IMP-1a | open | | |

## Dogfood cutover

Slices CUT-1a to CUT-1c in [`ROADMAP.md`](../ROADMAP.md), after IMP-1. These rows stay open until
the Goal v2 Phase 1 exit and the owner adds them to a phase.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| CU-1 | CUT-1a | docs-parity check of the daily-operations checklist | 100% of listed operations covered; 0 undeferred gaps | an operation without a command or a deferred reason fails naming it | DX-SHIP, CLI-1g, IMP-1d | open | | |
| CU-2 | CUT-1b | host runbook plus a written 14-day proof | 14 consecutive days; 0 dropped Sessions | a dropped Session fails naming the day and the Session id | CUT-1a, IMP-1d, DX-SHIP | open | | |
| CU-3 | CUT-1c | rollback drill on a fixture host or spare volume | 1 rollback within 60 min; 0 lost Sessions by count and hash | a late or lossy drill fails naming the step | CUT-1a, REC-1b | open | | |

### Dogfood row D: a worktree per coding Session

Every coding Session on a repository Workspace runs in its own Git worktree and branch, made at
create from a base ref and kept or removed at archive. Fork UI, remote hosts and pruning beyond
archive stay out.

<!-- prettier-ignore -->
| ID | Check | KPI target | State | Proof | Rerun by |
|---|---|---|---|---|---|
| D1 | `services/node` worktree tests: `session.create` with `worktree: {baseRef, branch}` makes the worktree at the base revision on the named branch and records it; an existing branch is refused | 1 worktree on the named branch, recorded on the Session; 0 orphans after a refused create; exit 0 | in progress | | |
| D2 | `services/node` worktree test: two coding Sessions on one repository | 2 distinct worktree roots and branches; 0 shared paths; exit 0 | in progress | | |
| D3 | `services/node` archive and prune tests: a clean worktree is removed, a dirty one never is, and the branch keeps unpushed commits | 1 clean removal with a proof; 0 dirty removals; branch tip kept; exit 0 | in progress | | |
| D4 | `pnpm --filter @maiaos/cli test` and `pnpm --filter @maiaos/sdk test`: `session create --base <ref> --branch <maia/name> --json` | the branch reaches `worktree.branch` and the JSON output; an invalid branch or `--branch` without `--base` refused before transport; exit 0 | in progress | | |
| D5 | contract note in the dogfood brief; PR squash-merged green, branch deleted | 1 merged PR | in progress | | |

## Dogfood row E: routines on the Node

The dogfood plan's row E: a cron or event routine on the Node runs an agent, its runs are visible, it
can be paused and resumed, and routines import from a portable file.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| DE-1 | E1 | Node test: a cron routine created through preview and confirm fires at its slot and starts an agent Session | test exit 0; fire recorded within 60 s of the slot | a late or missing fire fails naming the slot and the routine | - | ticked | squash `4b56e8fb0` (PR #447); PR CI 45219797840 green on 8d24fda24, whose tree equals the merge commit's. `scheduler.test.ts` "E1: a cron routine created through preview and confirm fires at its slot and starts an agent Session within the minute" passes; Node routine, events and v090-v099 vitest 385 passed, 2 env-gated benchmark skips. Live on an isolated test Node: the fire was recorded 0.128 s after its slot and listed by `routine runs --json`. The agent launch there was refused for lack of an executor account; the real agent start is the dogfood run | independent verifier rerun on main 4b56e8fb0 (23 Nov 19:3xZ, not a builder); lead rerun on 8d24fda24, same tree as 4b56e8fb0 (Node 583 passed); live check on a test Node |
| DE-2 | E2 | Node test: an event routine fires on a test event, never on earlier events or on its own Sessions | test exit 0; 1 fire per new event batch, 0 self-triggered fires | an extra or missing fire fails naming the event id | E1 | ticked | squash `4b56e8fb0`; PR CI 45219797840. "E2: an event routine fires once per new event batch, never on earlier events or on its own Sessions" passes, with the event-folding and payload-Session guard cases in `routine.test.ts` | independent verifier rerun on main 4b56e8fb0 (23 Nov 19:3xZ, not a builder); lead rerun on 8d24fda24, same tree as 4b56e8fb0; earlier verifier mutation proof |
| DE-3 | E3 | `routine.runs` through protocol, SDK and `maia --json routine runs` | tests exit 0; each run carries outcome, time and Session id | a run without status, time or Session link fails naming the fire | E1 | ticked | squash `4b56e8fb0`; PR CI 45219797840. Node "E3: lists every routine's fires newest first, pages by cursor and filters by routine"; protocol routine runs contract tests (40 of 40); SDK "routine SDK lists runs …" (`listRoutineRuns`, 371 of 371); CLI `routine runs` tests including `--json` and exit 66 for an unknown routine (1559 of 1559) | independent verifier rerun on main 4b56e8fb0 (23 Nov 19:3xZ, not a builder); lead rerun on 8d24fda24, same tree as 4b56e8fb0; live `routine runs --json` on a test Node |
| DE-4 | E4 | Node test: pause, then resume | test exit 0; 0 fires while paused, 1 or more after resume | a fire while paused fails naming the slot | E1 | ticked | squash `4b56e8fb0`; PR CI 45219797840. "E4: a paused cron routine fires nothing, and a resumed one fires again from its next slot" and "E4: a paused event routine fires nothing, and a resumed one does not replay what it missed" pass. Live: a paused routine had 0 fires 43.8 s after its slot | independent verifier rerun on main 4b56e8fb0 (23 Nov 19:3xZ, not a builder); lead rerun on 8d24fda24, same tree as 4b56e8fb0; earlier verifier mutation proof; live check on a test Node |
| DE-5 | E5 | CLI test: `maia routine import` of a portable routine file | test exit 0; `--dry-run` creates 0; re-import = 0 changes; an unknown host is refused | a second create on re-import or an accepted unknown host fails naming the routine | E1 | ticked | squash `4b56e8fb0`; PR CI 45219797840. `apps/cli/src/routine/import.test.ts`: `--dry-run` creates nothing; re-import of an active or paused routine is unchanged with 0 preview and 0 confirm; `host_unknown` and `host_mismatch` are refused before any create; credentials are never read, sent or printed (CLI 1559 of 1559) | independent verifier rerun on main 4b56e8fb0 (23 Nov 19:3xZ, not a builder); lead rerun on 8d24fda24, same tree as 4b56e8fb0 |
| DE-6 | E6 | contract under Contracts in the dogfood note; PR merged by squash, branch deleted | CI green on the merge commit | a red check or missing contract line blocks the merge | E1-E5 | ticked | contract lines dated 22 and 23 Nov under Contracts in the dogfood note; squash `4b56e8fb0` on main (PR #447, 23 Nov 19:22Z) authored with the noreply identity, with the Growth-Accepted and Metrics-Accepted trailers; PR CI 45219797840 green (10 pass, 0 fail) on 8d24fda24, whose tree equals the merge commit's; remote branch `feat/df-e-routine-import` deleted | independent verifier rerun on main 4b56e8fb0 (23 Nov 19:3xZ, not a builder); lead, from GitHub state (CI is the verifier) |

## Before a public release

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| REL-1 | N2-TLS | a release-plan check in `publish.yml` plus a contract test of the reach policy: a public-release build refuses a reach bind that has no TLS and sits outside the encrypted-overlay range (100.64.0.0/10) | 0 cleartext reach binds outside the overlay range in a public release | a public-release plan with a cleartext bind outside the overlay range fails, naming the bind and the setting | N2, D-238 | open | | |

## Phase 2

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| P2-1 | X3 | contract tests: a Linux test Node reads a local test page through the browser tool; a macOS Node reads an app tree or reports the missing permission | 0 calls without a grant succeed | a call without a grant is refused; an unavailable tool reports the reason | P1-45, D-X3 | open | | |
| P2-2 | RW | contract test of rewind to a checkpoint | the pre-rewind state is a recoverable checkpoint | a rewind without a defined checkpoint is refused | P1-45 | open | | |
| P2-3 | QED | contract test of edit and reorder of queued messages | 0 originals run after an edit | an edit that loses the race with dispatch is reported | P1-45, QCAN | open | | |
| P2-4 | EXIT-P2 | the opened Phase 2 items ticked at a recorded commit, with a new DX-IMPROVE, a green DX-GATE and DX-SHIP | 0 dropped Sessions per canary | any open opened item refuses the exit | P2-1, P2-2, P2-3 | open | | |

## The Maia panel (APP-2)

Slices APP-2.0 to APP-2.8 in [`ROADMAP.md`](../ROADMAP.md), the app lane the owner reordered on
22 November 2026 (D-278): the local panel first, then the cloud panel, desktop and mobile. The
app lead builds the `clients` rows and the runtime lane the `runtime` rows; a non-author reviewer
or CI reruns each check before a tick. Each local journey is `apps/panel/e2e/<surface>.spec.ts`
on the `test-node` browser-test project. A step whose operation the Node lacks must show the
unavailable state naming its `[APP-1 -> runtime]` issue; the row records how many steps ran
live. Cloud rows are proven in the private control plane's repository and recorded here.

Dogfood scope (D-278 item 12, 22 November 2026): AP-0 to AP-2, AP-4 and AP-6 to AP-8 run before
the live dogfood on 24 November; AP-3, AP-5 and AP-9 to AP-22 stay `open` and are deferred until
after it. The screen task sessions keep their own rows (APP-R R1 to R5, APP-S S1 to S5) in their
pull requests and map them to AP-6 and AP-7.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| AP-0 | APP-2.0 | non-author review of the D-278 record and these rows, which also checks the record and these rows for vendor, product and infrastructure names | 11 of 11 criteria scored; 3 of 3 gates passed by the chosen option, each with a named check; 0 vendor names | an option that fails a gate is not chosen; a vendor name blocks the review | D-114, D-226, D-230, N3 | ticked | `7a921fc8b` (#388), CI 45078698808 | reviewer (non-author peer, recheck of `12bc49a4c`); the later scope cut `f87de597d` only by CI 45075476468 (genericity, documentation) |
| AP-1 | APP-2.1 | `pnpm lint:documentation`, `pnpm lint:documentation-contract` and `prettier --check ROADMAP.md .mission/DOD.md`, plus a non-author review of the ledger rows | 100% of APP-2 rows have every ledger field; each check exits 0 | a row with an empty field fails the review | APP-2.0 | ticked | `7a921fc8b` (#388), CI 45078698808 | reviewer (non-author peer, `4af7a263d`); CI 45075476468 |
| AP-2 | APP-2.2a | `pnpm --filter @maiaos/client-core test` and `pnpm --filter @maiaos/web-ui test`, each with an import test that fails on a host, shell, native or server module, a capability test and a version-skew test; `pnpm --filter @maiaos/panel build`; `pnpm install --frozen-lockfile` | 0 host imports in both packages; each command exits 0; 0 third-party runtime packages added to the lockfile | a stale read replacing a newer revision fails a test; a new Node instance without a snapshot reload fails a test; a screen without its operations that does not show the unavailable state fails a test | APP-2.0 | in progress | | |
| AP-3 | APP-2.2b | the console's build and unit tests in the private control plane's repository, with `@maiaos/web-ui` at an exact canary version | the build exits 0; 0 copies of a web-ui screen in the console | a console that copies a screen instead of importing it fails the review | APP-2.2a | open | | |
| AP-4 | APP-2.3r | Node and CLI contract tests in the runtime lane's pull request | a code works 1 time and expires; 100% of requests with a foreign origin or host, or with one factor, refused; 0 non-loopback panel listeners; a revoked session refused on its next request and its open socket closed | a request without both factors is refused before any operation runs | N3 | in progress | | |
| AP-5 | APP-2.3s | Node and SDK contract tests in the runtime lane's pull request | a persona change shows in the next turn's context 1 time; 0 memory reads outside the scope | a change without a confirmation is refused | APP-2.0 | open | | |
| AP-6 | APP-2.3a | `apps/panel/e2e/routines.spec.ts` on `test-node` at 1440x960 and 390x844, with an accessibility scan | journey exits 0; a run shows within 60 s; 0 console errors; 0 accessibility violations | an invalid schedule is refused by the Node and shown | APP-2.2a, APP-2.3r, B5 | open | | |
| AP-7 | APP-2.3b | `apps/panel/e2e/sessions.spec.ts` and `apps/panel/e2e/agents.spec.ts` on `test-node` at 1440x960 and 390x844, with an accessibility scan | journey exits 0; 0 console errors; 0 accessibility violations | a steer of a finished turn is refused and shown | APP-2.2a, APP-2.3r, APP-2.3s | open | | |
| AP-8 | APP-2.3c | `apps/panel/e2e/restart.spec.ts` on `test-node` | the session survives; the same routine shows again within 15 s; 1 reload offer; 0 console errors | a panel that keeps a stale record or loses the session fails | APP-2.3a | open | | |
| AP-9 | APP-2.4r | Node and SDK contract tests in the runtime lane's pull request | a person reads 100% of the mail of agents they own and 0 of others | a read of another person's agent mail is refused | BRD-1a | open | | |
| AP-10 | APP-2.4a | `apps/panel/e2e/mailbox.spec.ts` on `test-node` | journey exits 0; 0 console errors; each step live or unavailable with its request named | a refused send that is not shown fails | APP-2.3a, APP-2.4r | open | | |
| AP-11 | APP-2.4b | `apps/panel/e2e/skills.spec.ts` on `test-node` | journey exits 0; 0 console errors; each step live or unavailable with its request named | a drifted skill overwritten without notice fails | APP-2.3a, X1, SKL-1e | open | | |
| AP-12 | APP-2.4c | `apps/panel/e2e/connectors.spec.ts` on `test-node` | journey exits 0; 0 secret values in the page or its requests | a secret value in the page fails the journey; only its name shows | APP-2.3a, S73b, SEC | open | | |
| AP-13 | APP-2.4d | `apps/panel/e2e/inbox.spec.ts` on `test-node` | journey exits 0; 0 console errors | an answer to a settled item that is not refused and shown fails | APP-2.3a, IN1 | open | | |
| AP-14 | APP-2.4e | `apps/panel/e2e/notifications.spec.ts` on `test-node` | 1 notification per new item; 0 content in a notification payload | a payload with item text fails | APP-2.4d | open | | |
| AP-15 | APP-2.4s | Node and SDK contract tests in the runtime lane's pull request | 100% of pages with raw HTML or an unknown component refused at write | an invalid page is refused naming the component | APP-2.0 | open | | |
| AP-16 | APP-2.4f | `apps/panel/e2e/pages.spec.ts` on `test-node`, with a page that carries raw HTML and an unknown component | journey exits 0; 0 raw HTML rendered; 0 frames; 0 page network requests | raw HTML that renders fails | APP-2.3a, APP-2.4s | open | | |
| AP-17 | APP-2.5a | Node and SDK contract tests on a test control plane: pair, relay a request, revoke from each side | a code works 1 time and expires; 0 outbound links on a default install; 0 inbound listeners added; an open link closes on revoke; 0 credential values in output or logs | a revoked or expired link, or one whose key differs, is refused before any request runs | APP-2.0, N3 | open | | |
| AP-18 | APP-2.5b | the console e2e on 2 test Nodes, in the private control plane's repository | journey exits 0 on 2 of 2 Nodes; 0 credentials in output | a revoked Node that still answers fails | APP-2.2b, APP-2.5a | open | | |
| AP-19 | APP-2.5c | the console e2e on 2 test Nodes, in the private control plane's repository | journey exits 0 on 2 of 2 Nodes; a run shows within 60 s; 0 credentials in output | a consequential step without its confirmation fails | APP-2.3b, APP-2.5b | open | | |
| AP-20 | APP-2.6 | `pnpm --filter @maiaos/desktop test:headless` loads the panel build and passes `routines.spec.ts` through the bridge | journey exits 0; 0 dropped Sessions across a shell update | an update that would drop a Session is refused | APP-2.5c, ZU1a | open | | |
| AP-21 | APP-2.7 | a native mobile bundle export of `@maiaos/client` and its routines journey at 390x844 in the client's mobile browser-test project | the export exits 0; journey exits 0; 0 content in a push payload | a revoked phone is refused | APP-2.6, PH2 | open | | |
| AP-22 | APP-2.8 | the IMP-1a dry-run and apply tests | 100% of importable items match counts and hashes | an item that cannot be imported is named with a reason | IMP-1a, APP-2.3b | open | | |

## Local panel: Routines and runs (dogfood row APP-R)

Screens in `packages/web-ui/src/features/routines/` for the 24 November live dogfood. The
coordinator of the shared web UI package reviews and merges the pull request. These rows map to
AP-6 (APP-2.3a); R2 and R3 run against the row DF-E contract until it merges.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| APR-1 | R1 | `pnpm --filter @maiaos/web-ui test` (Routines list and create form component tests) and the `routines.spec.ts` axe checks at 1440x960 and 390x844 | tests exit 0; 0 axe violations | a create without a preview, or a list showing a row the Node did not answer, fails a test | APP-2.2c | ticked | `bfd3170f9` (#406); `pnpm --filter @maiaos/web-ui test` 337/337; `routines.spec.ts` axe 0 violations at 1440x960 and 390x844; PR CI 45111300126 | independent verifier, rerun on `723025117`; non-author review by the app coordinator |
| APR-2 | R2 | `routines.spec.ts` on the test Node: a run the Node adds shows on the Runs screen | the new run shows within 60 s; spec exits 0 | a Runs screen that never rereads fails the spec at 60 s | R1, DF-E `routine.runs` | ticked | `bfd3170f9` (#406); `routines.spec.ts` shows a new run in about 13 s (limit 60 s) against the DF-E `routine.runs` contract at the relay; rerun on a real Node when DF-E merges | independent verifier, rerun on `723025117` |
| APR-3 | R3 | `routines.spec.ts`: pause, resume and import of a portable routine file on the test Node | spec exits 0; 0 console errors | a stale revision, a refused file or a console error fails the spec | R1 | ticked | `bfd3170f9` (#406); `routines.spec.ts` pause/resume (real out-of-band conflict) and import exit 0; 0 console errors; panel e2e 50/50 at both widths | independent verifier, rerun on `723025117` |
| APR-4 | R4 | `pnpm --filter @maiaos/web-ui build lint` and `pnpm --filter @maiaos/panel build lint`; the web-ui import test; operations reach the Node only over the panel's authenticated same-origin route | each exits 0; 0 platform imports in `@maiaos/web-ui` | an import of a server, native or framework module fails the import test | APP-2.3r | ticked | `bfd3170f9` (#406); web-ui and panel build, lint and typecheck exit 0; web-ui import test 13/13 (0 platform imports); local auth comes with the Node panel route with pairing (#394) | independent verifier, rerun on `723025117` |
| APR-5 | R5 | pull request merged by the coordinator, squash, branch deleted, PR CI green | 1 squash commit on main; CI green | a red check or an unreviewed head blocks the merge | R1, R2, R3, R4 | ticked | `bfd3170f9` (#406), squash by the app coordinator, branch `feat/app-df-routines-runs` deleted; PR CI 45111300126 green | app coordinator (non-author review, merge) |

## Local panel: Sessions, steer, goal and Agents (dogfood row APP-S)

Screens in `packages/web-ui/src/features/sessions/` (`session/`, `goal/`, `agents/`) for the
24 November live dogfood. The coordinator of the shared web UI package reviews and merges the
pull request. These rows map to AP-7 (APP-2.3b); the e2e runs answer S2 and S3 at the test relay
with the row DF-B and DF-C contracts, because the test Node cannot run a Session.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| APS-1 | S1 | `sessions.spec.ts` on the test Node at 1440x960 and 390x844: Sessions list, detail with branch and base, transcript text from `turn.show`, a new turn shows without reload; `pnpm --filter @maiaos/web-ui test` | spec exits 0; the new turn shows within 10 s; 0 console errors; 0 axe violations | a failed events page restarting from cursor 0, or one unreadable turn blanking the detail, fails a test | APP-2.2c | ticked | `996f61d1e`: `playwright test` 76/76 (38 per project, 0 flaky), web-ui vitest 639/639; PR CI 45127617694 | verifier (non-builder agent, rerun on `996f61d1e`); PR CI |
| APS-2 | S2 | `sessions.spec.ts`: steer preview and confirm on the running turn (native and interrupt-restart paths) | spec exits 0; the confirm carries the running turn, its input and the preview's proof | a steer of a finished turn is refused and shown in words | S1, DF-B | ticked | `996f61d1e`: `playwright test` 76/76 (38 per project, 0 flaky), web-ui vitest 639/639; PR CI 45127617694 | verifier (non-builder agent, rerun on `996f61d1e`); PR CI |
| APS-3 | S3 | `sessions.spec.ts`: goal show, set, update with the shown revision, clear, and a conflicting update | spec exits 0; the update sends the revision on screen | a stale revision shows "The goal changed elsewhere" and offers a reload | S1, DF-C | ticked | `996f61d1e`: `playwright test` 76/76 (38 per project, 0 flaky), web-ui vitest 639/639; PR CI 45127617694 | verifier (non-builder agent, rerun on `996f61d1e`); PR CI |
| APS-4 | S4 | `agents.spec.ts` on the test Node: create and revise a persona through `agents.change.preview` and `.confirm`, then chat opens the Agent's Session | spec exits 0 at both widths; 0 console errors; 0 axe violations | a change without a preview is impossible; a failed start never creates a second Session | APP-2.2c | ticked | `996f61d1e`: `playwright test` 76/76 (38 per project, 0 flaky), web-ui vitest 639/639; PR CI 45127617694 | verifier (non-builder agent, rerun on `996f61d1e`); PR CI |
| APS-5 | S5 | pull request merged by the coordinator, squash, branch deleted, PR CI green | 1 squash commit on main; CI green | a red check or an unreviewed head blocks the merge | S1, S2, S3, S4 | ticked | `e6affa5da` (#419), squash by the app coordinator, branch `feat/app-df-sessions-agents-goal` deleted; PR CI 45135478708 green on head `16b4384d2` | app coordinator (non-author review, merge) |

## Later ledgers

Slices COST-1, POL-1, CAS-1 and ENT-1 in [`ROADMAP.md`](../ROADMAP.md), under Later, gated. These
rows stay open until their gates are met and the owner adds them to a phase.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| LT-1 | COST-1a | usage journal and CLI view contract test | 100% of settled turns have a row; 1 view per scope | a row with prompt text fails naming the field | H6-CLI | open | | |
| LT-2 | COST-1b | cap contract test (cap of 1 unit) | 1 refusal after the cap; 0 in-flight turns cut | raising the cap without confirmation is refused | COST-1a | open | | |
| LT-3 | POL-1a | explain contract test on allow, deny and cap | 3 of 3 name rule and revision | a deny without a named rule fails | CAP | open | | |
| LT-4 | POL-1b | dry-run contract test | 0 mutations; 1 would-deny on a wider grant | a dry-run that writes a receipt fails | POL-1a | open | | |
| LT-5 | CAS-1a | plan, apply and rollback contract test | 1 preview with 0 writes; rollback restores digest 1 | a tampered digest is refused | CFG-1g, X1 | open | | |
| LT-6 | CAS-1b | drift contract test on 2 Nodes | 1 drift event within 12 s; 0 silent overwrites | an unapplied edit that disappears fails | CAS-1a, N1 | open | | |
| LT-7 | ENT-1a | record create, update, show and list | 1 update per revision; 0 lost fields | a stale revision is refused | D-219 | open | | |
| LT-8 | ENT-1b | event and cursor replay test | 1 event per mutation; 0 duplicates | a payload with record content fails naming the field | ENT-1a, N5 | open | | |

## Dogfood row B: native steer (S6n)

Native `turn.steer` for the Claude Code and Codex executors (dogfood row B, 22 November). The
interrupt-and-restart fallback stays for every executor that declares no native steer.

<!-- prettier-ignore -->
| # | ID | Check | KPI target | Failure path | Depends | State | Proof | Rerun by |
|---|---|---|---|---|---|---|---|---|
| DFB-1 | B1 | `harness/registry/registry.test.ts` in `pnpm --filter @maiaos/node test` | exit 0; a steer-declaring adapter takes `native`; a non-declaring one takes `interrupt-restart` | a native declaration without a runtime is a configuration fault | S6 | ticked | head 9306bb96 (PR #401): `harness/registry/registry.test.ts` 17 of 17; native for claude-code and codex-cli, `interrupt-restart` without steer, steer without a runtime fails `configuration_invalid` | verifier aeaf2da1 (not a builder), 23 Nov |
| DFB-2 | B2 | Claude Code adapter tests (`harness/claude/turns.test.ts`, `session.test.ts`) | exit 0; the steer reaches the running turn; 0 restarts | a steer on a settled or interrupted turn is refused | B1 | ticked | head 9306bb96 (PR #401): `harness/claude/turns.test.ts` + `session.integration.test.ts` 22 of 22; steered answer with `interrupts: 0`; a leftover steer after an interrupt does not settle the next turn | verifier aeaf2da1 (not a builder), 23 Nov |
| DFB-3 | B3 | Codex adapter tests (`harness/codex/session.test.ts`) | exit 0; `turn/steer` names the running turn; 0 restarts | a Codex refusal fails the steer, and nothing is recorded | B1 | ticked | head 9306bb96 (PR #401): `harness/codex/session.integration.test.ts` 7 of 7; turn methods exactly `turn/start`, `turn/steer` (0 interrupts); a rejection fails the steer | verifier aeaf2da1 (not a builder), 23 Nov |
| DFB-4 | B4 | `session/turn/application/steer.test.ts` | exit 0; a retry under the same command ID replays; 1 input delivered | a different input under the same command ID is refused | B1 | ticked | head 9306bb96 (PR #401): `session/turn/application/steer.test.ts` + `harness/conversation/scheduler.integration.test.ts` 42 of 42; a retry replays the same receipt with 1 delivery; other input under the ID refused (also on real SQLite); a racing retry fails when the first delivery failed | verifier aeaf2da1 (not a builder), 23 Nov |
| DFB-5 | B5 | live smoke against the installed CLIs with a throwaway prompt | the steer lands mid-turn on both; 1 result per turn | a steer that starts a second turn fails | B2, B3 | ticked | 22 Nov 21:58Z (Claude, first probe 21:57Z) and about 23:20Z (Codex), on the worker host: Claude Code 2.1.325 stream-json with `--replay-user-messages`: steer sent at 6.4 s during `sleep 8`, echo after the tool result at 14.6 s, 1 result `SECOND`, num_turns 2. Codex 0.169.0 app-server: `turn/steer` at 6.3 s answered with the running turn ID, steered userMessage item in the same turn, command kept, 1 `turn/completed` (same turn) `SECOND` at 16.4 s. No secrets printed; probes in the lead cache, not the repo | lead (not the adapter builders) |
| DFB-6 | B6 | PR merged to main, CI green, squash, branch deleted | 1 merge | a red required check blocks the merge | B1-B5 | ticked | squash `cd57aba41` on main (PR #401, 23 Nov); CI run 45111682563 success on head 1e455004 (17 of 17 checks); local main Metrics pass against 5018e34e with the PR acceptance trailers; remote branch `feat/s6n-native-steer` deleted | lead, from GitHub state (CI is the verifier) |
