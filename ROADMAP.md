# Maia roadmap

Status: ready to develop, 18 November 2026 (origin/main 7ec0d099). Every slice row is a definition
of done: a check, a measurable KPI target, one failure path, its dependencies, its mutation class,
its lane and its state. `node scripts/quality/roadmap-policy.mjs` fails on a row that misses one.
Decisions are in the [decision log](https://maia-os.vllnt.com/en/docs/decisions). This file (D-227)
replaces the 4 November roadmap on the Maia site and the 10 November review draft. A pull request
that changes the status of a slice updates this file in the same pull request.

Columns of every slice table:

- **Check:** the command or observable result the lead reruns before the slice is done.
- **KPI target:** the number the check must reach (a count, a limit, a time or a percentage).
- **Failure path:** the one refusal or failure the check must also prove.
- **Depends:** the slices and decisions that must be done first (— for none).
- **Mutation:** `consequential` (preview, confirmation, compare-and-set with idempotency, then a
  receipt), `mutation` (an idempotent write with a receipt and no confirmation), `read` (no write)
  or `none` (tooling, tests or docs; no operation).

Slice states: **On main** (merged); **Review** (built, a pull request, the gate or landing is
pending); **Planned** (ready: only the slices and decisions in Depends are missing); **Blocked**
(needs the named owner action, approval, spend or prerequisite first). Capability claims use the
repository labels **Implemented**, **Source candidate**, **Planned**, **Unsupported** and
**Deprecated**. Lanes: runtime (Node, protocol, SDK, updates), clients (CLI, Desktop, mobile),
agents (Routines, standing agents, extensions), ui (design and shared UI).

## Outcome

**From one place, I drive all my coding agents and their Sessions, across every machine and
server I run, from the CLI, the Desktop app, my phone, or a bot that I allow in.**

One list and one inbox hold every Session on every connected Node, and a person can start, read,
steer, stop, fork and move a Session from any client. The milestones below deliver it: M1 any
harness (Claude Code, Codex, Pi, any Agent Client Protocol agent) on one contract, M2 many runners,
M3 zero-downtime updates, M4 CLI and MCP control for people and bots (a bot proposes, a person
confirms), M5 Desktop (Tauri), M6 mobile (Expo), M7 always-on agents, M8 third-party extensions
(D-114). Desktop and mobile are projections of Node operations, never their own authority.

Non-negotiables, in every slice:

- The Node is the source of truth; clients cache nothing as authority.
- Consequential mutations follow preview, confirm, compare-and-set with idempotency, then receipt.
- The Node binds to loopback by default. Private-network reach never replaces Maia
  authentication; nothing is publicly exposed by default.
- `packages/protocol` is the one operation contract; every surface is generated from it or checked
  against it.
- No agent, bot or child Session gets more access than the principal that created it.
- Effect throughout the TypeScript code; canary is the only release channel (D-202).
- A new dependency, protocol or hosted service needs an approved decision that names it.

## Where we are (origin/main b87813b4, 17 November 2026)

<!-- prettier-ignore -->
| Area | Today | Biggest gap |
|---|---|---|
| Operations | 212 request methods; 124 (23 features) carry per-surface projections: CLI 117, MCP 50, Desktop 78, mobile 0, voice 1. A separate table (`LOCAL_NODE_METHOD_EXPOSURE`) rates 5 eligible, 74 human-only, 133 unsupported | 88 methods have no feature entry; two exposure tables; no mobile exposure |
| CLI | 191 help usages in 32 families: 27 implemented, 164 source candidate | qualification; no written exemption path for SDK-only operations |
| Sessions | create, send, queue, interrupt, cancel, archive, resume, wait, diff, approvals; `session spawn` and orchestration runs; move to another Node from a summary (`session move`) | no steer or fork |
| Harnesses | Claude Code and Codex from a hard-coded list (`--executor <codex-cli or claude-code>`); `session.spawn` knows `maia-agent` and `pi` separately | no adapter registry (89 non-test files name an executor literal); no ACP executor |
| Runners | remote Nodes over SSH (`maia node install/register/list`), `--node` routing, fleet MCP, `maia dashboard` | SSH only; no placement choice or pairing; a phone cannot reach a Node |
| Updates | canary updater with soak, signature check and rollback (ZU2a); install refuses a Node that would not survive a reboot (ZU-C) | an update drains to idle, so running turns don't survive; no Desktop self-update |
| CI and release | PR CI, the publish plan and the Linux jobs run on the Linux pool (#306). Hosted runners are blocked by a billing hold: the macOS CI job is skipped (`HOSTED_RUNNERS_BLOCKED=true`) and in the 17 November publish run the macOS tarball build did not start (failed account payments), so npm publish was skipped. The last canary on npm is 0.1.0-canary.64 (5 November) | no canary publishes until the hosted jobs can run (CP1) |
| Secrets | Node secret store: macOS Keychain, Linux `systemd-creds` | no scoped grants to Sessions, no masking in events, no access log |
| MCP | `maia mcp` over stdio: 50 tools generated from the MCP projections, plus a worker MCP injected into Sessions | no authenticated remote endpoint; no bot identity |
| Bots, triggers | signed outbound webhooks: 14 hook event kinds | no inbound trigger; no approval, inbox or Node-health events |
| Desktop | Tauri shell with 78 reviewed operations, cockpit, terminal and interaction views, the self-build loop (D1) and the Workspaces sidebar (D2); remote Nodes polled over SSH | no create or rename from the app (D3); one Node per sidebar (D6) |
| Mobile | Expo 57 renderer builds for web; tokens from `@vllnt/ui-core` (T1) | no mobile projection, pairing, push, native build or install |
| Agents | cron and manual Routines; a Routine runs a Project Agent (`template.agentId`, A1) or continues the Agent's home Session (`mode: continue`, A2), both source candidates | no inbound triggers (B5), no once or interval schedules or catch-up (A6), no brief card (A4) |

Almost everything is a **source candidate**: the code is on main and qualification is pending;
nothing becomes **Implemented** before it passes the release gates. Landed since the 10 November
draft: #304 to #310; #302 and #303 landed on 9 and 10 November.

Refresh the figures with `node scripts/quality/registry-parity.mjs` (CLI), the built
`@maiaos/protocol` (`LOCAL_NODE_REQUEST_METHODS`, `MAIA_FEATURE_OPERATIONS`, `HOOK_EVENT_KINDS`),
`DESKTOP_NODE_METHODS` (`apps/desktop/src-tauri/src/node_methods.rs`), `gh run list --workflow
publish.yml` and `npm view @maiaos/cli dist-tags`.

## How a slice is done

A slice is done when the lead, not the builder, reruns all of these and they pass:

1. **The contract runs end to end:** protocol registry entry, SDK method, Node handler, receipt
   policy, CLI command, the MCP tool when exposed to agents, then the Desktop and mobile
   projections the slice names, with a contract test per operation. A client slice adds no
   operation; a runtime slice lands it first.
2. **The slice's own check passes and reaches its KPI target,** including its failure path (and a
   test that fails without the fix, for a bug fix).
3. **Consequential operations prove the mutation path:** the preview writes nothing; a stale
   revision, a changed input and an expired confirmation are refused; a retry with the same
   idempotency key returns the same receipt.
4. **`pnpm check:changed` and green PR CI.** Slices that touch the process host, containment, launch
   or updates also pass on the Linux runner; Desktop and native mobile slices pass on a macOS runner
   (blocked while hosted runners are, see Q4).
5. **Docs and decisions are current** in the same PR; a lasting choice gets a decision log entry
   numbered by the lead. At milestone exit, a week on the maintainers' own Nodes finds no
   release-blocking gap.

## How many Nodes become one place (v1)

A client holds one scoped credential per Node (N3). The SDK fans out reads and subscriptions and
merges them for display; every write goes to the one Node that owns the target, and that Node
writes the receipt. Each Node stays the authority for its own Sessions, and a person is a principal
on each Node they connect to. There is no control Node and no shared state plane in v1 (D-228).

## Order

M0 lands the work in flight. M1 to M4 run in parallel in different lanes. M5 and M6 project the
operations of M1 to M4; M7 needs IN1, B5 and N4; M8 needs B2, B1 and S47b. D0 design runs in
parallel and freezes each screen before its client slice. DOCS-1 starts right after the current H2 slice, before the remaining H2 slices, CFG-1 and CLI-1.
CFG-1 follows H2, CLI-1 follows CFG-1, AX-1 follows CLI-1, and BRD-1 follows AX-1.
GOAL-1 follows CLI-1b, CLI-1c and X2b, and may run in parallel with AX-1.
SKL-1 follows CLI-1g and X1, and may run in parallel with AX-1 and GOAL-1.
IMG-1 (released Node image) and REC-1 (snapshot and restore) may run in parallel with Phase 1 once
ZU1c is done; SLEEP-1 follows A2, A6 and B5. PRV-1 follows H7, and may run in parallel with IMG-1
and REC-1 once H7 is done; ACP-speaking CLIs in PRV-1 also need H4. IMP-1 follows CLI-1b and
CLI-1c, and may run in parallel with later Phase 1 work. CUT-1 follows the Goal v2 Phase 1 exit
and IMP-1d. COST-1, POL-1, CAS-1 and ENT-1 stay under Later, gated.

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
  6. A6 after N4; PR1 after D-233; X1 after D-234; SEC after IN1 (the A3 vault stays deferred).
     DRIFT after N5, IN1 and X2b.
  7. ZU1a to ZU1e and U1-CLI. From then on DX-SHIP is mandatory: every canary reaches Nodes through
     that update path with no dropped Session.
- **Phase 1 exit:** every Phase 0 and Phase 1 row is a source candidate on origin/main at one
  recorded commit, with the B7 qualification, a Phase 1 DX-IMPROVE, DX-IMPROVE-1, DX-SHIP-1, DX-GATE-1,
  a green DX-GATE, DX-SHIP, and
  both proofs per item: test Nodes (two local Nodes plus the Linux runner) and a separate private
  verification on real Nodes, reported as a generic summary.

Later in this goal, not in Phase 1: computer-use and browser tools (X3, D-X3), rewind to a
checkpoint (RW), edit and reorder queued messages (QED).

## DX: ship velocity (standing, every phase)

Five metrics, kept as a running series on the tracking issue: (1) time from merge to canary
installed on Nodes (while CP1 blocks npm canaries, measured against the documented local-canary
install of that commit), (2) PR CI wall time, (3) local loop time for lint, typecheck and test of a
typical change set, (4) flaky tests in the stated window, (5) failed or rolled-back Node updates and
any dropped Session.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| DX-BASE | Baseline for the five metrics: numbers, the commands that produced them, the flake and update windows, the commit SHA | `node scripts/metrics/dx-report.mjs check <report>` exits 0 on the dated baseline report | 5 of 5 metrics carry a number, a command and a commit SHA | a report missing one metric, its command or its SHA exits 1 naming the gap | — | none | runtime | On main (#321, #324) |
| DX-LEAN | Scripts and CI follow the lean-dev defaults: test workers capped at 2 locally, Turbo `--concurrency=2` locally, ESLint `--cache`, incremental `tsc`, no idle dev servers or watchers, affected-only CI, shared pnpm store, a documented Node heap cap | `node scripts/quality/lean-dev.mjs` exits 0 in PR CI | 0 missing defaults; every exception has a one-line reason next to the setting | removing `--cache` from one lint script exits 1 naming the script | — | none | runtime | On main (#322) |
| DX-GATE | A phase exit is refused when a metric regressed against the baseline or the last accepted phase-exit report, unless the owner accepted a named exception | `node scripts/metrics/dx-report.mjs gate <report> --against <baseline>` exits 0 | 0 unaccepted regressions across the 5 metrics | a planted regression exits 1; a missing report exits 1 (fails closed); an owner-accepted exception passes and is named | DX-BASE | none | runtime | On main (#321) |
| DX-IMPROVE | Each phase leaves at least one measured improvement on one of the five metrics | the lead reruns the before and after commands and posts both numbers with the commit SHA on the tracking issue | at least 1 metric improved per phase exit | DX-GATE refuses a phase-exit report with no improved metric | DX-BASE, DX-GATE | none | runtime | On main (#320; Phase 0 measured, re-proven at each phase exit) |
| DX-SHIP | Every canary reaches Nodes through the zero-downtime update path once ZU1a to ZU1e are done | the upgrade suite updates test Nodes to a recorded canary with live Sessions | 0 dropped Sessions per canary; each failed or rolled-back update adds 1 to metric 5 | a Session dropped during the update fails the suite | ZU1a, ZU1b, ZU1c, ZU1d, ZU1e | none | runtime | Planned |
| DX-IMPROVE-1 | Phase 1 exit target for PR CI time | PR CI timing of the last 10 successful PR runs, created to last update, plus each required job's duration (`gh run list`, `gh run view`) | p90 at most 15 min and median at most 8 min; no required job over 10 min | the slowest job is named in the Phase 1 exit report, with a fix PR | DX-BASE | none | runtime | Planned |
| DX-SHIP-1 | A merge-to-canary timer and a failed-update counter, recorded per canary release | the DX report for each canary release | metric 1 and metric 5 have a number for 100% of canary releases | a canary release without both numbers fails the report check | DX-BASE | none | runtime | Planned |
| DX-GATE-1 | Local loop time (`pnpm check:changed` on the changed packages) recorded per change set and reported at each phase exit | the DX report at each phase exit | 0 regressions against the recorded loop-time baseline | a phase-exit report whose loop time regressed, or that has none, is refused | DX-BASE, DX-GATE | none | runtime | Planned |
| GEN | A fail-closed denylist check, its terms in the Actions secret `MAIA_GEN_DENYLIST` (one term per line, matched case-insensitively, kept outside the repository), fails the build on deployment-specific identifiers in source, fixtures, commit messages and PR text; public package scopes already in the repository are allowed | `node scripts/quality/genericity.mjs` in PR CI and in the pre-push and pre-publish scans | 0 matches; the log prints file and line only, 0 matched terms | a planted fixture with a fake term from the secret fails; a missing or empty secret fails closed and reports unverified | — | none | runtime | Blocked (the denylist CI secret is an owner action) |

## M0: land the work in flight

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| G1 | Gates survive a loaded host: headroom off in tests, calm resource readings in the remote test home | `pnpm check:changed` green at host load 8 to 16 | 0 headroom refusals inside tests at load up to 16 | the guard test fails when a built-Node spawn misses the helper | — | none | runtime | On main (#302, #303) |
| HRB | Hang guards: the lint-policy child has a 30 s limit; a hung Skills CLI ends at the host wall limit | `node --test scripts/quality/lint-policy.test.mjs` and the Skills list integration test pass | the lint-policy child ends within 30 s | a hung Skills CLI child ends at the wall limit instead of hanging the gate | — | none | runtime | On main (#305) |
| G2 | The gate refuses to start below 8 GB available and shows the number; `dev:worktree create` branches from origin/main with no group-writable files | the gate headroom test and the worktree test under `node --test scripts/dev/` pass on the Linux runner | refuses below 8 GB; 0 group-writable files in a new worktree | at 7 GB available the gate exits 1 printing 7 and 8; `MAIA_GATE_MIN_AVAILABLE_GB=0` lets it start | G1 | none | runtime | On main (#323) |
| D1 | Desktop self-build loop: build identity, ready record, a follower that rebuilds and reloads, rollback to the last ready build | desktop unit and follower tests; the Linux acceptance run on the final head | rollback to the last ready build in 1 step | a failed rebuild keeps the last ready build running | — | none | clients | On main (source candidate) |
| A1 | A Routine runs a Project agent (the template's `agentId` on `routine create`) | contract test; after the next tick `routine show` lists the fire's Session, which records the agent's revision | 1 Session per fire, carrying 1 agent revision | an unknown `agentId` is refused at `routine create` | — | consequential | agents | On main (source candidate) |
| A2 | Standing agent: `mode: continue` fires into one Session | contract test: two fires land in one Session | 2 fires, 1 Session, 0 turns run twice | a fire while the previous turn is unsettled is skipped as an overlap | A1 | consequential | agents | On main (source candidate) |
| D2 | Sidebar: Workspaces, then Projects, then Sessions | `playwright test --project=desktop-chromium e2e/sidebar.spec.ts` | 14 of 14 pass; 0 sidebar renders on j/j/k | an unreachable Node shows its unreachable state, not an empty list | D1 | read | clients | On main (source candidate) |
| S1 | `maia session move <session> --to-node <node>`: preview, seed from a summary, archive the source | the move tests with two deterministic Nodes | dry run writes 0 records; a retry creates 0 extra Sessions | refused during an active turn and when the source Node is unreachable | — | consequential | runtime | On main (source candidate) |
| C1 | CLI parity: every request method has a CLI usage or a written exemption | `node scripts/quality/registry-parity.mjs` exits 0 | 212 of 212 request methods (100%) have a usage or an exemption with a reason | dropping one usage exits 1 naming the method | — | none | clients | On main (#317) |
| DOC | The decision log carries D-206 to D-227 with real status (the site copy ends at D-205); component READMEs match the code; links to old site roadmap sections (docs/benchmarks.md, docs/development.md, docs/effect.md, docs/source-organization.md, services/node/AGENTS.md) point at ROADMAP.md | a README-count script compares each README count with the registry and exits 0 in PR CI | 22 of 22 decisions D-206 to D-227 with a status; 0 README count mismatches; 0 links to the old site roadmap | the Desktop README's 73 operations against the allowlist's 78 exits 1 | — | none | runtime | On main (#319) |

M0 exits when every row is On main and the gate queue is empty. "Review (landing)" means the work
is built on a local branch that is not yet pushed.

## M1: meta harness, any harness on one contract

Bar: a native harness is one adapter folder (`services/node/src/harness/<name>/`) plus the H7
checklist; an ACP agent is one registry entry. The UI and policy never branch on a harness name;
clients take labels and capabilities from `executors.list`.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| H1a | Executor registry: `ExecutorKind` becomes a registered id (the `session.spawn` harness values join it); each executor declares capabilities (turn start, interrupt, steer, queue, streaming, tools and MCP, approvals, plan mode, context handoff, fork, resume, policy enforcement). Adapter interface in `services/node/src/harness/registry/`; a test-only third executor is a first-class registration; no method without an M1 consumer | registry contract tests in `pnpm --filter @maiaos/node test`; the test-only executor runs a full turn through the CLI | 3 registered executors; harness-literal lint at 0 new findings | a harness-name literal outside `harness/<name>/` and the registry fails the lint | D-229 | read | runtime | On main (#328) |
| H1b | Fallbacks for a missing capability: steer by interrupt-and-restart (a person sees which was used), fork by context handoff | contract tests with the test executor, which declares neither native steer nor fork | 2 of 2 fallbacks taken and reported to the person | an undeclared capability call fails naming the executor and the capability | H1a | read | runtime | On main (#331) |
| H2 | Claude Code and Codex move onto the contract; the executor ternary in `run-desktop-node.ts` goes; capabilities are reported truthfully, and only permission modes the harness enforces are offered | the existing Claude Code and Codex suites green; the harness-literal lint in PR CI | 89 non-test files naming an executor literal outside the adapters and registry drop to 0 | offering a permission mode the harness does not enforce fails a contract test | H1a | none | runtime | On main (#339, #343) |
| H3 | Replay-fixture test kit: harness runs recorded locally in a clean home with a neutral hostname for shared scenarios (simple, multi-turn, queued turn, interrupt, steer, resume, tool call, approval, fork), redacted of paths, tokens, hostnames and prompt text; CI only replays | the replay suite in PR CI plus the fixture scan | 9 scenarios for every registered executor, the test executor included; 0 unredacted fixtures | an unredacted fixture fails the scan; a missing capability without a declared fallback fails | H1b | none | runtime | Planned |
| H4 | ACP executor: one generic adapter; a registry entry gives binary discovery, args, environment, login check and permission-mode mapping. CI uses a Maia-owned ACP stub agent; one real agent (named in D-H4) is recorded for H3 | the stub and the recorded agent pass H3 | 0 lines of adapter code per ACP agent | removing an entry removes it from `maia executors list` | H3, D-H4 | none | runtime | Blocked (D-H4: deferred by the owner on 18 November; the ACP SDK is a new dependency) |
| H5 | Pi executor: Pi (official `@earendil-works/pi-*` packages, out of process) as a registered executor, replacing the separate `session.spawn` Pi path | `maia session create --executor pi` runs a Pi turn and passes H3 | 9 of 9 H3 scenarios | a missing Pi binary makes `maia executors show pi` report unavailable with the reason | H3 | none | agents | Planned (not in goal v2) |
| H6-CLI | Headless half of H6: `maia executors list` and `show` report, per connection, the login state, models and usage or rate-limit readings; two connections for one executor are both listed and selectable; a Session switches executor, model or connection where the capability allows | CLI contract tests for list, show, two-connection selection and an allowed switch, against two test Nodes | 2 of 2 connections listed and selectable | a refused switch names the missing capability | H1a | consequential | runtime | Planned |
| H6-UI | Client half of H6: the Desktop picker shows only declared capabilities and plan mode where declared | Playwright picker test at desktop and phone widths | 0 undeclared capabilities shown; 0 console errors | an executor without plan mode shows no plan-mode control | H6-CLI | read | clients | Planned (not in goal v2) |
| H7 | "Add a harness" guide and check: registration points for a native harness (adapter folder, registry entry, H3 fixtures, docs page) or an ACP agent (registry entry, H3 fixtures) | the add-a-harness check script in PR CI | 0 missing registration points for every registered executor | deleting one fixture exits 1 naming the executor and the point | H2, H3 | none | runtime | Planned |
| X2a | Harness commands: executors declare native slash commands by harness version, transport and class (read-only, mutating, refused); declared commands pass through from CLI and MCP and are listed only where declared; commands that change permissions, login, working directory or MCP servers are refused or mapped to a Maia operation | CLI and MCP contract tests: the test executor plus one declared command on Claude Code and one on Codex | 3 declared commands pass; 0 undeclared commands run | an undeclared command is refused by name; a bot's mutating command returns a preview, not a receipt | H1a, A7, D-235 | consequential | runtime | Planned |
| S6 | Steer a running turn: `turn.steer`, native where declared, otherwise interrupt-and-restart, which needs a confirmation because it discards in-flight work (the D-224 rule) | H3 steer scenario on Claude Code and Codex plus a contract test | 2 of 2 harnesses pass; 0 source turns continue after a confirmed fallback | a steer on an idle Session is refused; the fallback without confirmation is refused | H1b, D-224 | consequential | runtime | Planned |
| S7 | Fork a Session: `session.fork` at a turn, native or by context handoff, with a new worktree from the checkpoint | contract test | the fork's history equals the source's up to the fork turn; 0 changes to the source tree and history | a fork at a turn the Session does not have is refused | H1b | consequential | runtime | Planned |
| S8 | Attachments on a turn: files and images on `turn.send` (size cap, type allow-list, stored per Session, passed through when supported) | contract test | 0 bytes uploaded for a refused file; the cap and allow-list are documented settings | an oversize or disallowed file is refused before upload | H1a | mutation | runtime | Planned |
| QCAN | Cancel a queued message, including when cancel races dispatch; edit and reorder are later (QED) | contract test with a deterministic dispatch race | 0 cancelled messages start; 0 messages run twice | a cancel that loses the race is reported as already dispatched | — | mutation | runtime | Planned |

## DOCS-1: Public docs that match each release

Bar: the public Maia docs always match a release. Pages are authored as MDX in this repository's
`docs/`; the docs site imports them per release tag and shows the version on every page, so nothing
is hand-copied. Every canary carries a changelog entry, a GitHub release with the same version, the
docs and the reference assets. A bad page fails here, in PR CI, not on the site (D-242).

Layout and page contract (agreed with the docs site, 19 November):

- `docs/index.mdx`, `docs/nav.json` (ordered sections: `[{ id, title, pages: [slug, ...] }]`),
  `docs/<section>/<slug>.mdx` and `docs/assets/` for images referenced relatively;
  `CHANGELOG.md` at the repository root.
- Frontmatter: `title` (required), `description` (required, at most 160 characters), `section`,
  `order` (a fallback; `nav.json` sets the order), `since` (a release tag), `draft` (`true` keeps
  the page unpublished). A slug comes from the file path.
- Plain MDX only until the site ships its component allow-list: no imports or exports, no raw HTML,
  no scripts, links between pages relative only, no internal infrastructure names, no competitor or
  third-party product names. The allow-list will admit only `Callout`, `Tabs`, `CodeGroup`,
  `Steps`, and `CliCommand id=...` and `ConfigKey path=...`, which render from `cli-help.json`
  and `config-schema.json`; a page never restates options.
- Generated reference pages (`docs/reference/cli.md`, `docs/reference/config.md`) are plain
  Markdown with `title`, `description` and `order` (CLI-1g, CFG-1g).

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| DOCS-1a | First pages and the docs contract check: `docs/index.mdx`, one representative page and `docs/nav.json`, merged early so the docs site builds its importer against them; a local contract check of the layout and page rules above runs in PR CI | `node scripts/quality/documentation-contract.mjs` in PR CI, with a test per rule | 100% of pages pass; every `nav.json` slug has a page and every published page is in `nav.json` | a planted page with an import, raw HTML, an absolute link, a missing or 161-character description, or a denylisted name fails naming the file, the line and the rule | GEN | none | runtime | On main (#341) |
| DOCS-1b | Every page in the layout: the contributor pages (`docs/development.md`, `docs/effect.md`, `docs/testing.md`, `docs/benchmarks.md`, `docs/source-organization.md`) move to `docs/<section>/<slug>.mdx` with frontmatter, and every link to them from rules, READMEs and lint messages follows; the AGENTS.md rule that public docs live on the site gives way to D-242 | the docs contract check plus a repository link check | 0 pages outside the layout; 0 broken links to a moved page | a link to an old path fails the link check naming the source file and the target | DOCS-1a | none | runtime | On main (#345) |
| DOCS-1c | Changelog: `CHANGELOG.md` in strict Keep a Changelog form, one `## [x.y.z-canary.n] - YYYY-MM-DD` heading per canary with entries from the merged pull request titles and their `(#PR)` references, and compare links at the bottom; the canary release workflow writes it, with no hand edits, and the tag's tree holds its own heading | a changelog check in PR CI (format, order, links) plus a release-job test that renders the next entry from recorded pull request titles | 1 heading and 1 GitHub release with the same version for every canary since DOCS-1 | a malformed heading, a heading without a release or a release without a heading fails naming the version | DOCS-1a | none | runtime | Planned |
| DOCS-1d | Docs, changelog and reference index at the tag: the canary release attaches the docs bundle, `CHANGELOG.md`, `maia-reference-index.json` and the `cli-help.json`, `config-schema.json` and `sdk-api.json` assets (schema `maia.reference/v1`, canonical JSON, a SHA-256 per asset in the index); today's `maia-reference-*.json` assets take the agreed names | the release job builds the docs bundle twice from the tag and compares the bytes, then checks every asset against the index | docs build reproducible from a tag; 100% of assets listed in the index with their SHA-256 | a missing asset or a byte difference fails the release job before it publishes | DOCS-1b, DOCS-1c | none | runtime | Planned (first proven on the first canary after CP1; until then by a dry run of the release job on the Linux pool) |
| DOCS-1e | The docs site's own checks: the reusable docs lint workflow from the docs site replaces the local check of the same rules, and the component allow-list is admitted once the site ships it | the reusable workflow in PR CI | 0 rules checked only locally; 0 components outside the allow-list | a page with a component outside the allow-list fails naming it | DOCS-1a | none | runtime | Blocked (the docs site publishes the workflow and the allow-list) |

KPIs for the milestone exit: 100% of pages pass the docs contract check; a changelog entry and a
matching release for every canary since DOCS-1; the docs build is reproducible from a tag.

## CFG-1: Minimal settings surface

Bar: a person runs Maia with 0 environment variables. Every setting lives in one validated
`config.toml` with one generated reference; environment variables are reserved for the Maia home,
non-interactive automation and the standard network variables. Release builds read no test
switches, and no setting name carries a third-party product name.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| CFG-1a | One config schema: `config.toml` gains `[node]`, `[network]`, `[log]` and `[telemetry]` tables, validated by one Effect Schema that also generates the JSON Schema; the unwired `maia.config/v1alpha1` document is either wired as the validator or deleted (decision) | config schema tests in `pnpm --filter @maiaos/agent test` and `pnpm --filter @maiaos/node test` | 100% of keys typed with a default and a range; 1 schema source | an unknown key, a wrong type or an out-of-range value fails at start with an error naming `table.key`, the expected type and the file line | — | none | runtime | On main (#346) |
| CFG-1b | Node policy moves from environment variables to `[node]` (port range, secret store, host authority, headless approvals, 4 headroom thresholds, 2 Session caps, compile cache); each old variable stays a deprecated alias for one canary and logs one warning | contract tests that set each key in the file and each alias in the environment | user-facing environment variables at most 5 (from 20); 0 required | a key set in both the file and the environment uses the environment value for one canary and logs the deprecation once; after that canary the alias is ignored and a test proves it | CFG-1a | none | runtime | Planned |
| CFG-1c | Merge and derive: the Desktop profile variable folds into the shared profile setting; the agent directory derives from the Maia home; the voice credential is read from the login store only; the Node-executable override moves to dev scripts | contract tests for Desktop and CLI on one profile | 1 profile setting across CLI, Desktop and Node | a Desktop start with the removed variable set warns and uses the shared profile | CFG-1a | none | clients | Planned |
| CFG-1d | Strip test switches from release builds: one build-time flag compiles out every test hook read in shipped code; the two test-mode gates become one | a release-build scan in `publish.yml` lists environment reads in the built CLI, Node and Desktop | 0 test-switch reads in release artifacts (from 24) | a planted test-switch read in a release build fails the scan naming the file | — | none | runtime | Planned |
| CFG-1e | Generic setting names: every environment variable, config key and build input that carries a third-party product name is renamed to a generic or registry-id form (13 names today), with a one-canary alias for user-facing ones | the private-names check plus a setting-name lint in PR CI | 0 setting names with a third-party product name | a planted variable name with a denylisted term fails the lint | H2, GEN | none | runtime | Planned |
| CFG-1f | Missing necessary settings: outbound proxy (`HTTPS_PROXY`, `NO_PROXY` or `network.https_proxy`), custom CA file (`NODE_EXTRA_CA_CERTS` or `network.ca_file`) for every outbound call, `log.level` for Node and CLI, a documented telemetry statement with `telemetry.enabled` | contract tests through a local test proxy with a self-signed CA | 100% of outbound calls (release source, gateway, updates) honor proxy and CA; 4 of 4 settings documented | a call through the proxy without the CA fails with an error naming the CA setting; an invalid log level fails at start | CFG-1a | none | runtime | Planned |
| CFG-1g | One generated settings reference: `maia config list --json` and `maia config get/set/validate/path`; a `config-schema.json` release asset on every canary (schema `maia.reference/v1`, canonical JSON, SHA-256, listed in `maia-reference-index.json`) with `keys[]` (dotted `path`, `type`, `default`, `flag`, `env` (null unless one of the at most 5 user-facing variables), `description`, `since`, `deprecated` and a TOML `example`) and `precedence` as data (`flag`, `env`, `config.toml`, `default`); `docs/reference/config.md` and an environment-variable section are generated from the same JSON, with an `#<dotted.key>` anchor per key | a docs-parity check in PR CI regenerates the page from the JSON and fails when the committed page is stale | 100% of config keys and user-facing variables documented with type, default and owner; 0 undocumented reads; the asset ships in the first canary after CFG-1g lands | a new environment read without a registry entry fails the check naming the file and variable; a stale page fails naming the key | CFG-1a, DOCS-1d | mutation | clients | Planned |

KPIs for the milestone exit: 0 required environment variables; at most 5 user-facing
environment variables; 0 test-switch reads in release artifacts; 0 setting names with a
third-party product name; 100% of settings in one generated reference; every config error names
the key and the file line.

## CLI-1: Coherent CLI surface

Bar: every `maia` and `maia-node` command follows one grammar: the same global options, the same
confirmation flags, the same names for the same concepts, machine output on every command, and
documented exit codes, all checked from the typed command tree. Every command and subcommand has
`--help` with usage, flags, examples and exit codes; `--help --json` matches the `cli-help.json`
reference; `maia help agents` is the concise how-to-drive-Maia guide for AI agents.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| CLI-1a | Grammar lint over the typed command tree: one name per concept (harness, owner, Node target, reasoning level, inline text), `-stdin` suffix for stdin inputs, no multi-letter short flags, flag names lowercase kebab-case | `node scripts/quality/cli-grammar.mjs` in PR CI over `treeUsages()` | 0 findings (today: 5 concept clusters with 2 to 5 spellings, 1 multi-letter short flag) | a planted usage with a second spelling of a concept fails naming both spellings | — | none | clients | Planned |
| CLI-1b | One confirmation contract: `--dry-run`, `--confirm-stdin` and `--yes` on every two-phase command in both binaries; `maia-node --confirm` becomes `--confirm-digest` with a one-canary alias | CLI contract tests for every two-phase leaf | 28 of 28 two-phase usages accept all three (today 5 accept `--yes`) | `--no-input` without `--yes` or `--confirm-stdin` exits 64 naming the flags | — | none | clients | Planned |
| CLI-1c | Machine output everywhere: every leaf accepts `--json` (streams emit one JSON event per line), `maia agent` accepts `--json` in print mode | a tree test that runs `--help --json` and a `--json` smoke per leaf | 100% of leaves accept `--json` except shell-script output, which is listed by name | a leaf that prints non-JSON under `--json` fails the smoke | — | none | clients | Planned |
| CLI-1d | Generic harness arguments: harness names in positional arguments and flags become registry ids from the executor registry (`--harness <id>`, `--harness-bin <id>=<path>`), with one-canary aliases | the harness-literal lint over the command tree | 0 harness literals in the CLI grammar | an unknown harness id exits 64 listing the registered ids | H2, CLI-1a | none | clients | Planned |
| CLI-1e | Missing commands and options: `maia logout`, `maia update [--check]` delegating to the Node release path, global `--verbose`/`--quiet`, global `--cwd`, `maia config` (from CFG-1g) | CLI contract tests per new command | 5 of 5 added and qualified | `maia update` on a busy Node refuses or drains per the update policy and exits 75 | CFG-1f, CFG-1g | consequential | clients | Planned |
| CLI-1f | Exit codes and non-interactive mode proven: every leaf maps its failures to the documented codes and never prompts under `--no-input`, `--json` or a non-terminal stdin | a tree-wide test with stdin closed | 100% of leaves; 10 documented exit codes, 0 undocumented | a leaf that prompts with stdin closed, or exits with an undocumented code, fails naming the leaf | CLI-1b | none | clients | Planned |
| CLI-1g | One generated CLI reference: a `cli-help.json` release asset on every canary for both binaries (schema `maia.reference/v1`, canonical JSON, SHA-256, listed in `maia-reference-index.json`) with `groups[]` (`id`, `title`, `order`: getting-started, sessions, agents, nodes-and-reach, connections-and-auth, config, release-and-update, diagnostics) and `commands[]` (`group`, `name`, `synopsis`, `summary`, `options[]` with `flag`, `type`, `default`, `env` and `description`, `examples[]`, `exitCodes[]`, optional `since` and `deprecated`); `docs/reference/cli.md` is generated from the same JSON, with an `#<group>-<command>` anchor per command | a docs-parity check in PR CI regenerates the page from the JSON and fails when the committed page is stale | 100% of usages documented; 0 drift between the tree, the asset and the page; the asset ships in the first canary after CLI-1g lands | a usage added without regenerating the page fails the check naming the usage | CLI-1a, DOCS-1d | none | clients | Planned |
| CLI-1h | Agent-friendly `--help`: every command and subcommand in both binaries prints usage, flags, at least one example and exit codes | a tree test of `--help` on every usage | 100% of usages include usage, flags, examples and exit codes | a command or subcommand that lacks help or an example fails the test naming it | CLI-1g | none | clients | Planned |
| CLI-1i | `--help --json` matches the reference: the machine-readable help of every usage equals the matching record in `cli-help.json` (schema `maia.reference/v1`) | a tree test that compares `--help --json` with the asset for both binaries | 100% of usages; 0 drift between `--help --json` and `cli-help.json` | a mismatch fails naming the usage and the field; a leaf whose `--help --json` is not valid JSON fails the CLI-1c smoke | CLI-1c, CLI-1g | none | clients | Planned |
| CLI-1j | `maia help agents`: a concise how-to-drive-Maia guide for AI agents covering commands, confirmation flags, JSON output, the goal command, config and exit codes; also accepts `--json`; the page is generated from or checked against `cli-help.json` | a contract test of the text and `--json` output plus a CI drift check against the asset | 1 guide; 0 drift against `cli-help.json`; `--json` validates against `maia.reference/v1` | a planted missing command or a stale flag fails the check naming it; `--no-input` never prompts | CLI-1g, CLI-1h, CLI-1i | none | clients | Planned |

KPIs for the milestone exit: 0 grammar-lint findings; 100% of leaves with `--help` and `--json`;
100% of commands and subcommands with usage, flags, examples and exit codes in `--help`; 0 drift
between `--help --json` and `cli-help.json`; `maia help agents` ships and matches the reference;
100% of two-phase commands with the same three confirmation flags; 10 documented exit codes and 0
undocumented; `--no-input` never prompts; 1 generated reference for both binaries; 0 harness
literals in the CLI grammar.

## GOAL-1: In-place goal update

Bar: a person can set, show, update, clear and inspect the history of a Session's goal from the
CLI and the app UI, without a manual clear and reapply. This milestone extends X2b: the stored
goal remains the authority, and `goal.set`, `goal.show`, `goal.clear` and the seven states stay
there. `maia goal update` is one atomic command: it clears the active goal and applies the new
goal on the person's behalf, keeps the Session and its context and history, applies at the next
turn boundary, rolls the previous goal back if apply fails, and logs both steps as one
goal-change event. A diff preview is shown before apply. Goals have versioned history with
rollback to any earlier version. Editing works in the default editor, from a file or from stdin,
including append or replace of a named section. There is no length cap that forces an external
brief file; if a brief file is still given, its contents are attached automatically. The same
commands work on manager Sessions and their children, with a policy option to propagate an
update to sub-sessions. Built-in and user templates, and a separate library of saved goals, can
be listed, edited, linted, reused and synced across connected machines. D-248 records the
owner's 19 November request. GOAL-1 is not in Goal v2 Phase 1.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| GOAL-1a | Command surface and client parity: `maia goal set`, `show`, `update`, `clear` and `history`, each with a matching app UI action; `--json` on every leaf; this extends X2b and does not replace `goal.set`, `goal.show`, `goal.clear` or the stored-goal authority (D-235) | CLI contract tests per leaf plus a UI parity check that every verb has a matching app action | 5 of 5 verbs on CLI and app UI; 100% of those leaves accept `--json` | a verb added on one surface without the other fails the parity check naming it | X2b, CLI-1b, CLI-1c, D-248 | consequential | clients | Planned |
| GOAL-1b | Atomic in-place update: `maia goal update` clears the active goal and applies the new goal in one command, with no manual steps; the Session, its context and its history stay intact; the new goal applies at the next turn boundary without a restart or a context clear; a failed apply restores the previous goal atomically; both steps are logged as one goal-change event in the Session log | contract test on a running Session: a mid-turn update, a failed apply, and a log inspection | 1 Session id unchanged; 0 context or history items dropped; 1 goal-change event per update; 1 failed apply restores the previous goal digest | an update that requires a separate clear, restarts the Session, or drops history fails naming the reason; a failed apply that leaves no goal, or two events for one update, fails the log check | GOAL-1a, X2b | consequential | agents | Planned |
| GOAL-1c | Diff preview before apply: `update` (and `use`) prints a diff of the current goal and the proposed goal; `--dry-run` writes nothing; apply happens only after confirmation or `--yes` | CLI contract tests for `--dry-run`, confirmation and `--yes` | 1 preview with 0 writes under `--dry-run`; 1 apply after `--yes`; 0 applies without confirmation under `--no-input` | `--no-input` without `--yes` or `--confirm-stdin` exits 64 naming the flags; a dry-run that changes the stored goal fails | GOAL-1a, CLI-1b | consequential | clients | Planned |
| GOAL-1d | Versioned goal history and rollback: every apply stores a new version; `maia goal history` lists versions; rollback to any earlier version uses the same atomic update path as GOAL-1b | contract test: three applies, a history list, rollback to version 1, and a refused missing version | 3 versions listed; rollback restores version-1 digest; 1 Session id unchanged | rollback to a missing version is refused naming the version; a rollback that restarts the Session fails | GOAL-1b | consequential | agents | Planned |
| GOAL-1e | Editors, files and partial edits, with no length cap: `maia goal update` opens the default editor when no file is given; `-f GOAL.md` and stdin apply a full text; a section can be appended or replaced by name; there is no length cap that forces an external brief file; if a brief file is still given, its contents are attached automatically | contract tests for the default editor, `-f`, stdin, append-section, replace-section, and a long-goal fixture | 5 of 5 input paths apply; 1 section append and 1 section replace; a fixture of at least 100 KiB applies in one command | a missing section name is refused; a goal at or above 100 KiB that is rejected, or that requires a side brief the command does not attach, fails naming the reason | GOAL-1b | consequential | clients | Planned |
| GOAL-1f | Manager Sessions and children: the same update path works on a manager Session and on a child; a policy option propagates an update to named or all sub-sessions, each as its own atomic update with its own goal-change event; without the option, children are left unchanged | contract test: a manager update without propagate, the same update with propagate to two children, and one child-only update | 0 children changed without the option; 2 of 2 children updated with it; 3 goal-change events when propagated; 0 Session restarts | a propagate without confirmation is refused; a failed child apply rolls back that child, is named in the receipt, and does not restart the child | GOAL-1b, A7 | consequential | agents | Planned |
| GOAL-1g | Built-in templates and `maia goal new --template <name>`: six built-in templates (repo manager, feature build, bug fix, release, research, cleanup), each with the standard sections (objective, scope and out-of-scope, definition of done with one testable row per feature, autonomy rules that say never ask and decide and log plus an escalation list, parallelism and dependencies, capacity limits, verification and stop conditions); variables are filled from flags or prompts | contract test: `new --template` for each built-in name, plus a variables-from-flags run and a prompted run | 6 of 6 templates render all 7 standard sections; 1 flag-filled and 1 prompted variable set | a missing required variable under `--no-input` exits 64 naming the variable; a built-in missing a standard section fails the lint naming the template and section | GOAL-1a | consequential | clients | Planned |
| GOAL-1h | Template library: `maia goal template list`, `show`, `save` and `edit`; a person can save any goal as a template; templates live in a user or a project templates folder, kept separate from saved goals, and sync across connected machines with no new hosted service | contract tests for list, show, save, edit, and a two-Node sync of one user and one project template | 4 of 4 commands; 2 of 2 folders sync on two test Nodes; 0 new hosted services | a save that writes into the saved-goals folder fails naming the path class; a sync conflict is refused or snapshotted, never a silent overwrite | GOAL-1g, N1 | consequential | clients | Planned |
| GOAL-1i | Template lint and rebase: `maia goal lint` flags missing definition-of-done, autonomy or stop sections before apply; `maia goal update --template <name>` rebases the active goal on a template through the same atomic update path as GOAL-1b | contract tests: lint on a complete template, lint on a fixture missing each of the three sections, and an update rebase with preview | 0 findings on a complete fixture; 3 of 3 missing sections named; 1 rebase keeps the Session id and writes 1 goal-change event | an apply of a lint-failing goal without an explicit override is refused naming the sections; a rebase that requires a manual clear fails | GOAL-1c, GOAL-1g, GOAL-1h | consequential | clients | Planned |
| GOAL-1j | Saved-goal library, kept separate from templates: `maia goal save [name]` saves the current or a named goal; `maia goal saved list`, `show`, `rename` and `delete` support search and tags and show the last-used date; saved goals are versioned, live in a user or a project saved-goals folder, sync across connected machines with no new hosted service, and have CLI and app UI parity | CLI and UI parity tests for save, list, show, rename and delete, plus search, tags, last-used, versioning and a two-Node sync | 5 of 5 commands on CLI and app UI; 1 search and 1 tag filter; last-used date set on use; 2 of 2 folders sync on two test Nodes | a save that writes into the templates folder fails naming the path class; a delete without confirmation is refused; a sync conflict is refused or snapshotted, never a silent overwrite | GOAL-1a, N1 | consequential | clients | Planned |
| GOAL-1k | Load a saved goal: `maia goal use <name>` opens the default editor or an interactive edit, shows a diff, and applies only after confirmation or `--yes`; if a goal is already active, the apply uses the same automatic clear-and-apply path as `update`; `maia goal use <name> --set key=value` overrides fields inline without opening the editor | contract tests: use with editor and confirm, use with `--yes`, use `--set` with no editor, use when a goal is already active, and a failed apply | 1 preview then 1 apply; 0 editor opens under `--set`; 1 Session id unchanged when replacing an active goal; 1 failed apply restores the previous goal digest | `--no-input` without `--yes` or `--confirm-stdin` or `--set` exits 64 naming the flags; a use that requires a manual clear, or a `--set` of an unknown key, is refused naming the key | GOAL-1b, GOAL-1c, GOAL-1j | consequential | clients | Planned |

KPIs for the milestone exit: 5 of 5 verbs on CLI and app UI; update is one atomic clear-then-apply
command with rollback of a failed apply; 0 dropped context or history items and 0 Session restarts;
1 goal-change event per update; rollback to any earlier version; 6 built-in templates with lint
before apply; saved goals kept separate from templates, with confirmed use and inline `--set`;
sync across connected machines and 0 new hosted services.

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
| SKL-1a | Skills command surface on the open skills CLI: `maia skills list`, `add`, `remove`, `outdated` and `update`; `outdated` lists what can be updated; every install, update and list call goes through the open skills CLI (`npx skills`); Maia does not invent a registry or format (D-249) | contract tests against a stub of the open skills CLI, plus a source check that install, update and list have one backend | 5 of 5 commands; 100% of install, update and list calls go through the open skills CLI; 1 outdated report | a code path that installs, updates or lists skills without the open skills CLI fails naming the path; a missing backend is refused naming the command | CLI-1b, CLI-1c, D-249 | consequential | clients | Planned |
| SKL-1b | First-party Maia skills: `maia skills install maia` installs skills that teach agents the Maia CLI, SDK, goal command and config; the skill files are generated from or checked against `cli-help.json` (and the config and SDK reference assets) so they never drift | `maia skills install maia` on a clean fixture plus a CI drift check against the reference assets | 1 command install; 0 drift against the CLI, config and SDK references; 4 of 4 topics covered | a planted flag added to `cli-help.json` but not to the skill fails the CI check naming the command; a hand-written contradiction of the reference fails | SKL-1a, CLI-1g, CFG-1g, GOAL-1a | consequential | agents | Planned |
| SKL-1c | Auto-update option: `off`, `notify` or `auto`, set per skill or globally; a per-skill setting overrides the global one | contract tests for each mode at global and per-skill scope | 3 of 3 modes; 1 per-skill override wins | `off` still updating fails; `notify` that writes an update fails; an unknown mode is refused naming the value | SKL-1a | consequential | clients | Planned |
| SKL-1d | Shared skills across connected machines: a sync option and per-machine overrides, extending X1 (digest-pinned Workspace set, fan-out, receipts, no silent overwrite) without replacing it | contract test on two test Nodes: sync on, one per-machine override, and a conflict | 1 receipt per Node per sync; 1 override kept local; 0 silent overwrites | a sync with the option off writes 0 remote changes; a conflict is reported and not silently overwritten | SKL-1a, X1, N1 | consequential | runtime | Planned |
| SKL-1e | App UI parity for skills: list, add, remove, outdated, update, `install maia`, auto-update settings and sync, each with a matching app UI action | CLI and UI parity tests for every skills operation | 100% of skills operations on CLI and app UI | an operation added on one surface without the other fails the parity check naming it | SKL-1a, SKL-1c, SKL-1d | consequential | clients | Planned |

KPIs for the milestone exit: 5 of 5 skills commands through the open skills CLI; 0 drift between
first-party Maia skills and the CLI reference; 3 of 3 auto-update modes; sync with per-machine
overrides and 0 silent overwrites, extending X1; 100% of operations on CLI and app UI; 0 new
registries or formats.

## AX-1: Experience benchmark suite

Bar: Maia is measurably better for the people and the agents that use it: faster to a first result,
lighter on the host, more resilient to faults, cheaper in tokens and clearer when something goes
wrong. AX-1 turns those claims into a repeatable suite of user stories with numbers, run on every
canary, so a regression fails before it ships. The suite is tool-neutral (a story suite, a metrics
collector, a fault injector and a public adapter interface); this repository ships only the Maia
adapter. Canary-only, no spend: runs use existing logins and local fixtures.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| AX-1a | Story format and 28 stories in `scripts/benchmarks/stories/*.yaml` (install, first run, login reuse, self-setup without a terminal, start and send, unattended goal, resume after kill, resume after restart, parallel Sessions, idle footprint, remote Node, non-interactive permission, long task, multi-repository, update while running, flaky network, low-memory host, observability, token efficiency, JSON scripting, sub-agent, queue and cancel, steer, fork, schedule, signed trigger, uninstall, bad input), each with setup, intent, a verifier script and budgets | `pnpm bench:lint` in PR CI | 28 of 28 stories with a verifier | a story without a verifier fails the lint naming it | CLI-1g | none | runtime | Planned |
| AX-1b | Adapter interface and the Maia adapter: an adapter module next to the stories in `scripts/benchmarks/` defines tool-neutral verbs (install, version, login check, Session start, send, read as JSON, wait, interrupt, resume, list, spawn, schedule, uninstall, capabilities) | the Maia adapter contract test | 14 of 14 verbs answered: the contract test passes for every verb Maia supports | an unsupported verb returns `unsupported` and is scored, never a crash | AX-1a | none | runtime | Planned |
| AX-1c | Metrics collector: wall time, pass or fail from the verifier (never the agent's own claim), human interventions, agent turns, tokens in and out, peak and idle RSS and CPU seconds from a per-run cgroup, install size, cold start p50 and p95, recovery time and work lost; output in schema `maia.bench/v1` | a schema test over recorded runs | 100% of runs validate against `maia.bench/v1` | a run without a verifier result is marked invalid | AX-1b | none | runtime | Planned |
| AX-1d | Fault injector: kill mid-turn, service restart, network loss and link down, a memory cap and update while running, scriptable per story | a self-test per fault | 5 of 5 faults prove they fired | a fault whose self-test sees no effect fails naming the fault | AX-1b | none | runtime | Planned |
| AX-1e | Agent driver and traces: an agent Session given only the story intent, the public docs and `maia help agents` runs each story, and every attempt is logged as JSONL (command, prompt hash, wait, human needed, error, tokens); a scripted driver runs the same story for deterministic numbers | a secret scan over the trace JSONL | 0 secret values in traces; prompt text stored only as hashes | a planted secret-shaped value in a trace fails the scan | AX-1c, DOCS-1b, CLI-1j | none | agents | Planned |
| AX-1f | Error clarity and scriptability rubrics: errors scored 0 to 3 (raw trace, message, message and cause, plus the next command), scriptability 0 to 3 (JSON, stable schema, exit codes, no terminal); the JSON-scripting story uses `--help --json` and `maia help agents --json` | rubric scripts over the JSON-scripting and bad-input story outputs, plus a parse of `--help --json` and `maia help agents --json` against `cli-help.json` | 2 of 2 rubrics computed by script, not by hand; 0 drift against the help asset | an output the rubric cannot parse scores 0 and is listed; a help-json mismatch is listed naming the usage | AX-1c, CLI-1i, CLI-1j | none | runtime | Planned |
| AX-1g | Canary gate and report: nightly on canary, 5 runs per story compared with the last canary; a Markdown report attached with the release assets | the nightly job, with a seeded 15% slowdown as its own test | a regression beyond budget (time +10%, RSS +10%, success -5 points, any work lost) fails the job; a clean canary passes | the seeded slowdown fails the job naming the story and the metric | AX-1c, AX-1d, DOCS-1d | none | runtime | Planned |

First targets, Maia's own budgets enforced by AX-1g: first run to first reply within 60 s with 0
interventions after login and at most 3 commands; recovery after a kill mid-turn within 10 s with 0
queued messages or approvals lost; a Node with 16 idle Sessions within 400 MiB RSS; 100% of list
and read commands with `--json` and documented exit codes, and of every command with `--help`
examples and `--help --json` matching the reference; an unattended goal on the reference
fixture succeeds in at least 9 of 10 runs with 0 interventions; 0 Sessions dropped during an update;
an error clarity average of at least 2.5, with a stable code on every error. They must hold on two
consecutive canaries.

## BRD-1: Agent work board

Bar: people, bots and every Session on every connected Node share one work board per Workspace.
Work is posted as tasks, a Session claims a task under a lease, logs progress in the task's
thread, links its pull request and settles it with a result; a person answers holds from the
inbox; nothing runs twice and nothing is lost when a Session or Node dies. The board extends
the existing Run ledger task graph (`run.ledger.*`, `dependsOn`, questions, mailboxes) instead of
adding a store, lives on the Workspace's home Node (the Node stays the source of truth), adds no
hosted service, and is private to its owner by default.

Board model (D-243): Workspace → board → path (a topic such as `dev` or `security/triage`) →
thread (a root message and its replies) → message (text, labels, links, schema-checked data).
A task is a thread with a state the Node keeps: `waiting`, `ready`, `claimed`, `blocked`,
`completed`, `failed`, `cancelled`. Actors are principals (person, bot) and Sessions acting for
a principal, shown as `<agent> via <principal>`; an agent name never adds access.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| BRD-1a | Board model and decision D-243: boards, paths, threads, messages, task states and actors in `packages/protocol`, migrated from the Run ledger task graph (existing runs read back unchanged); size limits are numeric settings (message 16 KiB, 10 links, 64 labels) | protocol contract tests plus a migration test over a recorded Run ledger fixture | 100% of existing Run ledger tasks readable after migration; 0 schema fields without a limit | a message over its size limit is refused naming the limit | H2, D-243 | none | runtime | Planned |
| BRD-1b | Tasks with claim and lease: `board.task.create`, `claim` (one id, or the oldest `--ready` task under a path matching `--label`), `renew`, `release`, `complete`, `fail`, `cancel`, `reopen`; lease default 5 minutes, compare-and-set on every transition; a claim held by a Session ends when the Session ends | a race test: 2 to 8 claimants on one ready task, 1,000 iterations, on two test Nodes | exactly 1 winner per task in 1,000 of 1,000 iterations; an expired lease readies the task within 1 s; 0 settles from a lost claim | a settle after the lease expired or after another claim is refused with `claim_lost` and changes nothing | BRD-1a | mutation | runtime | Planned |
| BRD-1c | Dependencies and plans: `--needs <task>` across paths, a plan file (JSON, keys, `needs`, labels, assignee) created with an idempotency key, the existing graph check refusing cycles; completing a task readies the tasks that waited only for it; a failed or cancelled prerequisite readies nothing | contract tests on a 20-task plan with fan-in and fan-out | dependents ready within 1 s of the last prerequisite; a rerun with the same key creates 0 tasks | a plan with a cycle or an unknown key (such as `need`) is refused before any task is created | BRD-1b | mutation | runtime | Planned |
| BRD-1d | Labels and filters: `key=value` labels on messages and tasks, a reserved `maia.` prefix the Node sets (task state, claimant, linked pull request), `--if <key>=<value>` and `--if-unset <key>` compare-and-set; every list, read and wait takes the same filters | contract tests | 100% of list, read and wait operations accept the filter set; a reserved label set by hand is refused 1 of 1 times | a stale `--if` label write is refused and the message is unchanged | BRD-1a | mutation | runtime | Planned |
| BRD-1e | Work log and structured results: replies, a result on settle, typed links (pull request, commit, Session, Node), and messages carrying data checked against a versioned schema registered per Workspace (`name@1`); a registered schema version is immutable | contract tests per schema operation | 100% of posted data validated; 0 edits to a registered version | data that fails its schema, or names an unregistered schema, is refused naming the field | BRD-1a | mutation | runtime | Planned |
| BRD-1f | Events, cursors and wait: every board change is an event in the Node's ordered log and in the N5 fleet stream (ids and kinds, never body text in hooks); `maia board tail`, `maia board wait [--after <cursor>] [--mentions] [--label ...] [--timeout]`; mentions of a principal or an agent name | contract tests with a forced reconnect between two waits | 0 missed or duplicated events across 100 reconnects; a wait returns within 1 s of the matching event | a wait past its timeout exits with the documented timeout code and prints the cursor to resume from | BRD-1a, N5 | read | runtime | Planned |
| BRD-1g | Hold for a person: `board.task.block --kind <needs_input or awaiting_approval>` ends the claim and creates an IN1 inbox item; the person's answer is posted to the thread and `unblock` returns the task to `ready` or `waiting`; a bot cannot unblock a hold it raised (B4) | CLI test on two test Nodes | 1 inbox item per hold; 0 bot unblocks accepted | an unblock by a principal without manage rights on the path is refused | BRD-1b, IN1, B4 | consequential | agents | Planned |
| BRD-1h | Goals and Sessions on the board: a Session declares the task it holds; X2b goal DoD lines can be created as board tasks and tick only when their task completes with an evidence link; DRIFT compares activity with the claimed task; CAP counts claims per principal across Nodes | contract test: a parent goal with 3 DoD lines fans out to 3 tasks claimed by child Sessions on two Nodes | 3 of 3 lines tick from task results; 0 lines tick without evidence; a stalled claim raises 1 drift item | a claim past the CAP limit is refused naming the cap | BRD-1b, X2b, DRIFT, CAP | consequential | agents | Planned |
| BRD-1i | Worker pool: `maia board run --ready <path> [--label ...] [--node <id>] --harness <id> -- <prompt-file>` claims a task, starts or reuses a Session on the chosen Node (N4), renews the lease while the turn runs, and settles from the turn result; Ctrl-C or SIGTERM releases the task; a lost claim interrupts the turn | end-to-end test: 8 tasks, 2 Nodes, 2 registered executors | 8 of 8 tasks settled; 0 tasks run twice; 0 Sessions left running after a cancel; lease renewal overhead under 1% of turn time | a Node that drops mid-turn releases the task within one lease and the task is claimed again | BRD-1b, N4, A7 | consequential | agents | Planned |
| BRD-1j | Wake and follow-ups: a Routine can trigger on a board event (reply, label change, mention, task state) through the B5 trigger path, and `maia board schedule <thread> "<text>" --in <duration>` posts a follow-up through A6, both running as the Routine or poster's principal | deterministic-clock tests plus an event-trigger contract test | 1 fire per matching event, 0 duplicate fires across a Node restart; a scheduled follow-up lands within 5 s of its time | a trigger whose owner lost read access on the path does not fire and raises an inbox item | BRD-1f, A6, B5 | consequential | agents | Planned |
| BRD-1k | Pull requests on the board: a task links a pull request through PR1; failed checks, conflicts and comments from allow-listed authors post to the task's thread and wake the claimant; comment text stays untrusted data; merging a linked pull request can complete the task when the task opts in | contract test against the PR1 fixture host | 100% of watched check failures posted within one poll interval; 0 untrusted comment text executed as an instruction without the claimant's own turn | a pull request linked from a Workspace without the Connection is refused naming the Connection | BRD-1e, PR1 | mutation | agents | Planned |
| BRD-1l | Access: per-path grants (`read`, `post`, `claim`, `manage`) for people, bots and Session agents; private by default (only the owner reads a new board); `maia board grants explain <principal> <path>`; a Session never gets more than its principal; secret-shaped text is refused at post (SEC) | AUTH-style contract tests, each failing without its fix | 0 reads outside a grant; 0 Session actions beyond the principal; 100% of planted secret-shaped values refused | a revoked grant is refused before any write; a post with a planted token is refused naming the rule, never echoing the value | BRD-1a, B3, N3, SEC, AUTH | consequential | runtime | Planned |
| BRD-1m | Views for people and agents: `maia board` (paths, threads, tasks, `read`, `show`, `--json` on every leaf), a board column in the N1 fleet view and `maia dashboard`, MCP tools generated from the registry (B1) and injected into every Session's worker MCP so every registered executor uses the board with no install step; the generated CLI reference covers the leaves (CLI-1g) | CLI tests, the MCP parity check and an end-to-end test per registered executor | 100% of board operations with a CLI and an MCP projection; every registered executor claims and completes 1 task through the injected tools | an operation added without a projection fails the parity check naming it | BRD-1b, BRD-1f, B1, CLI-1g | read | clients | Planned |

KPIs for the milestone exit: 0 tasks run twice and 0 lost tasks in the race, crash and reconnect
tests; a ready task is claimable within 1 s of its last prerequisite; 0 missed events across
reconnects; 100% of board operations on CLI and MCP; private by default with 0 reads outside a
grant; 0 new hosted services and 0 new runtime dependencies without a decision.

Later, gated (not in BRD-1): two-way mirroring of threads with chat and issue-tracker
Connections (after B5 ingress beyond the private network and an extension decision under D-114);
a Desktop board view (the client half, after M5); attachments over 1 MiB (after the shared-state
plane, D-219).

Order: BRD-1a → BRD-1b → BRD-1c, BRD-1d, BRD-1e in parallel → BRD-1f → BRD-1m (CLI and MCP
first, so agents can use the board early) → BRD-1g, BRD-1h as IN1, X2b, DRIFT and CAP land →
BRD-1i after N4 and A7 → BRD-1j after A6 and B5 → BRD-1k after PR1 (live use waits on the owner's
App registration; fixtures until then) → BRD-1l before any public release of the board.

## IMG-1: Released Node image

Bar: a person or a host can run a released Node from one published image, with a health check, no
secrets in the image, and a documented one-command start. Every canary that ships an image publishes
its digest. IMG-1 is not in Goal v2; it may run in parallel with Phase 1. D-244 records that this
work (with REC-1, SLEEP-1 and the Later tracks below) comes from retired private planning pages,
which are no longer a source of truth.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| IMG-1a | A container build file at the repository root builds the Node runtime; a CI job on the Linux runner builds it for each canary tag and records the digest | the image-build job in PR CI, plus a job on the canary tag | 1 reproducible image per canary; the digest is in the release assets | a build that needs a secret or a file outside the build context fails naming the path | — | none | runtime | Planned |
| IMG-1b | The image exposes an HTTP health check (liveness and readiness) that reports process health without Session content; a contained start serves it | a contract test that starts the image and probes the health path | 1 ready response after start within 30 s; 0 content fields in the body | a body that includes a Session id, path or prompt fails the test naming the field | IMG-1a | none | runtime | Planned |
| IMG-1c | Documented self-host start: one documented command runs the image with a persistent volume, a published health port and no required environment variables beyond the Maia home path; the page lives under `docs/` and is generated or checked in DOCS-1 | a docs-parity smoke: the documented command starts, the health check is ready, and `maia-node --version` matches the tag | 1 command; 0 undocumented flags; version equals the tag | a missing volume or a wrong tag fails the smoke naming the gap | IMG-1b, DOCS-1a | none | runtime | Planned |
| IMG-1d | Image hygiene: a release-build scan of the image filesystem and history | the scan in `publish.yml` | 0 secret files, 0 credential environment values, 0 build tools not on the allow-list | a planted credential file fails the scan naming the path, never printing the value | IMG-1a, CFG-1d | none | runtime | Planned |

KPIs for the milestone exit: 1 published digest per canary; health ready within 30 s; 0 secrets in
the image; the documented start command works on a clean Linux host.

## REC-1: Snapshot and restore

Bar: a person can take a verified snapshot of a Node's store and restore it onto the same or a fresh
Node, with a digest that must match. Update-time rollback (ZU1c) keeps its own path; this milestone
is the on-demand command self-hosters and a managed host both use. REC-1 is not in Goal v2; it may
run in parallel with Phase 1 once ZU1c is done.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| REC-1a | `maia node snapshot create` writes an atomic snapshot of the store to a named path, with a content digest and a schema version; a restore preview lists the digest, version and Session count and writes nothing | contract test on a Node with 2 Sessions and 1 open approval | 1 digest; the preview writes 0 bytes into the store | a snapshot taken during a write is refused or retried until consistent; a truncated file fails the preview naming the digest | ZU1c | none | runtime | Planned |
| REC-1b | `maia node snapshot restore` applies a snapshot onto an empty or compatible Node after confirmation; live Sessions are refused; the restored digest matches | contract test: snapshot, restore onto a fresh Node, compare digest and Session list | 1 matching digest; 2 of 2 Sessions and 1 open approval present; 0 turns replayed | a digest mismatch, a newer schema or a live Session refuses the restore naming the reason | REC-1a | consequential | runtime | Planned |
| REC-1c | A restore drill: the documented command sequence runs in CI on the Linux runner against a fixture snapshot, and a host can rerun it on a spare volume | the CI drill job plus a documented host runbook under `docs/` | 1 green drill per canary; restore completes within 15 min on the fixture | a failed drill fails the job naming the step; a runbook step that is not a command fails the docs check | REC-1b, DOCS-1a | consequential | runtime | Planned |

KPIs for the milestone exit: 1 matching digest after restore; 0 live restores without confirmation;
1 green drill per canary.

## SLEEP-1: Idle stop and wake

Bar: a Session or standing agent can stop when idle, keep its files and state, and start again on a
message or a schedule, without losing work. This is the Node-side contract a managed host uses for
an always-on agent computer. It is not in Goal v2; it follows A2, A6 and B5.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| SLEEP-1a | Idle stop: after a numeric idle setting, the Node stops the process, keeps the workspace volume and records a stopped-idle state; an in-flight turn is not stopped | contract test with a 2 s idle setting | 1 stopped-idle Session; 0 in-flight turns cut; workspace bytes unchanged | a stop during a turn is delayed until settle or refused naming the state | A2 | consequential | runtime | Planned |
| SLEEP-1b | Wake on a person or bot message, and on a due schedule or inbound trigger: the same Session id resumes, state reloads, and the wake is receipted | contract tests for a turn.send wake, an A6 due fire and a signed B5 trigger | 3 of 3 wake kinds resume 1 Session id; 0 lost queued messages; resume within 10 s of the wake | a wake while already running is a no-op with a receipt; a bad trigger is refused | SLEEP-1a, A6, B5 | consequential | runtime | Planned |

KPIs for the milestone exit: 0 work lost across an idle-stop and wake; 3 of 3 wake kinds resume the
same Session id; resume within 10 s.

## PRV-1: Additional agent CLI executors

Bar: every additional agent CLI that has a headless or ACP contract, and that this milestone
lists, is one native adapter folder (`services/node/src/harness/<name>/`) or one ACP registry
entry, plus the H7 checklist. The UI and policy never branch on an executor id; clients take
labels and capabilities from `executors.list`. A CLI already listed in the installed-harness
catalog is not an executor until its adapter lands. D-245 records the owner's 19 November
request to add these adapters, starting with the first catalogued CLI that is not yet an
executor, plus the union of other headless CLIs comparable control apps already run, plus
CLIs they lack that still meet the suite (including local-model CLIs). PRV-1 is not in Goal
v2. Native adapters follow H7; ACP-speaking CLIs also use H4 (D-245 lifts the earlier
deferral for that path).

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| PRV-1a | Shared adapter conformance suite: one contract for a native headless JSON or RPC adapter and for an ACP registry entry (binary discovery, login check, permission-mode mapping, turn start, interrupt, resume, and the H3 scenarios or a declared fallback for each miss) | the suite in PR CI against a Maia-owned stub adapter and a Maia-owned ACP stub | 9 of 9 H3 scenarios, or a declared fallback for each miss; 0 UI or policy branches on an executor id | a missing capability without a declared fallback fails naming the executor and the capability | H7 | none | runtime | Planned |
| PRV-1b | Adapter for the first additional catalogued CLI (owner request, 19 November): register it, detect the current binary names already in the installed-harness catalog, map login and permission modes, and run a Session turn | H3 replay or declared fallbacks on a clean home; the add-a-harness check; `maia executors show` and one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason; a missing registration point fails the H7 check naming the point | PRV-1a, H7 | none | runtime | Planned |
| PRV-1c | Adapter for the second additional catalogued CLI that is not yet an executor, on the same contract as PRV-1b | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1d | Adapter for the third additional catalogued CLI that is not yet an executor, on the same contract as PRV-1b | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1e | Adapter for the first additional widely used open headless CLI that is not in the installed-harness catalog | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1f | Adapter for the current official headless CLI of the second large model host, with JSON output | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1g | Adapter for the official headless CLI that ships with a hosted-git subscription plan, with JSON output | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1h | Adapter for that host's earlier official headless CLI, still maintained, on the same contract | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1i | Adapter for an official headless CLI with local-model support from a third large model host | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1j | Adapter for a second official headless CLI that comparable control apps already run, with a membership or API sign-in | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1k | Adapter for a third official headless CLI that comparable control apps already run | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1l | Adapter for an open headless CLI that talks to any model provider, including local ones | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1m | Adapter for a second open headless CLI that talks to any model provider | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1n | Adapter for a fourth official headless CLI that comparable control apps already run | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1o | Adapter for a fifth official headless CLI that comparable control apps already run | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1p | Adapter for an open headless CLI that comparable control apps already run on many model providers | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1q | Adapter for a sixth official headless CLI that comparable control apps already run | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |
| PRV-1r | Adapter for a third open headless CLI that comparable control apps already run, including against a compatible local or remote chat-completions endpoint | H3 replay or declared fallbacks; the add-a-harness check; one Session turn through the CLI | 9 of 9 H3 scenarios or a declared fallback for each miss; 0 UI or policy branches on the id | a missing binary makes `maia executors show` report unavailable with the reason | PRV-1a, H7 | none | runtime | Planned |

KPIs for the milestone exit: every listed CLI is a registered executor or an ACP registry
entry; 9 of 9 H3 scenarios, or a declared fallback, for each one; 0 UI or policy branches on
an executor id; a missing binary reports unavailable with the reason; 0 missing H7
registration points. Further CLIs that later pass PRV-1a enter through H7 or the ACP
registry, without a new milestone.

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
| IMP-1a | Shared importer contract: `maia import` with `--dry-run` and `--json`, a preview of counts, content hashes and skips, an apply that is idempotent on stable source ids, and a rollback that restores the pre-import store digest; planted secret-shaped values are refused or stored only as named references, never in plain text | contract tests on a fixture source: dry-run, apply, re-import, rollback, and a planted secret | 0 bytes written under dry-run; 100% of importable sessions and messages match counts and hashes; 0 duplicates on re-import; 1 rollback restores digest 1; 0 secret values in the store or the report body | a planted secret in the report or store fails naming the field, never the value; a skipped item without a reason fails the report check | CLI-1b, CLI-1c | consequential | runtime | Planned |
| IMP-1b | Importer for the first desktop chat app, including its bundled coding CLI: sessions and conversations, projects, history, settings, MCP config, and skills or instruction files, from an official export and from the documented local data directory | fixture built from documented layouts (no live account); IMP-1a contract plus a docs-parity page under `docs/` | 100% of importable items in the fixture match counts and hashes; 1 report lists every skip | a live data directory used as the fixture fails the test naming the path class, never a home path | IMP-1a | consequential | runtime | Planned |
| IMP-1c | Importer for the second desktop chat app, including its bundled coding CLI: the same item classes as IMP-1b, from an official account-export archive and from the documented local data directory | fixture from documented layouts; IMP-1a contract plus the docs page | 100% of importable items in the fixture match counts and hashes; 1 report lists every skip | a skipped official archive or local directory that was present is a failed report row | IMP-1a | consequential | runtime | Planned |
| IMP-1d | Importer for a session-manager app: threads, projects, history, settings, MCP config, and skill or instruction bindings, from a copied data directory of a stopped instance | fixture from the documented data layout; IMP-1a contract plus the docs page | 100% of importable threads and messages in the fixture match counts and hashes; 1 report lists every skip, including live provider sessions and run records the source does not export | an import against a live locked store is refused naming the reason; a secret file from the data directory in plain text fails naming the field | IMP-1a | consequential | runtime | Planned |

KPIs for the milestone exit: one documented command; 0 writes under dry-run; 100% of importable
sessions and messages verified by count and hash for all three sources; 0 duplicates on re-import;
rollback restores digest 1; 0 secret values in the store or the report; 100% of skips named with a
reason.

## CUT-1: Dogfood cutover

Bar: after the Goal v2 Phase 1 exit, our own development moves from the current external
session-manager app to Maia headless (CLI first). The first cutover is the repository managers on
the first private host that already runs them. A written parity checklist has no undeferred gaps; the
host then runs on Maia for a measured window with no dropped Sessions; a documented rollback returns
to the previous manager without lost work. D-247 records the owner's 19 November request. CUT-1 is
not in Goal v2 Phase 1.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| CUT-1a | Parity checklist: every daily operation used on that host with the current session-manager app has a Maia CLI or MCP equivalent, or an owner-deferred gap with a reason; the list lives under `docs/` and is checked in PR CI | a docs-parity check that every listed operation names a Maia command or a deferred reason | 100% of listed operations covered; 0 undeferred gaps | an operation added to the daily list without a command or a deferred reason fails naming it | DX-SHIP, CLI-1g, IMP-1d | none | runtime | Planned |
| CUT-1b | Cutover of the repository managers on the first private host: they run on Maia headless for a measured window, with Sessions imported where IMP-1d applies | a host runbook under `docs/` plus a written proof of the window (Session counts, drop count, dates) | 14 consecutive days; 0 dropped Sessions | a dropped Session fails the exit naming the day and the Session id, never prompt text | CUT-1a, IMP-1d, DX-SHIP | consequential | runtime | Planned |
| CUT-1c | Rollback drill: from a pre-cutover snapshot, the host returns to the previous session-manager app within a stated bound, and Maia Sessions remain readable | a drill against a fixture host or a spare volume, following the runbook | 1 successful rollback within 60 min; 0 lost Sessions (counts and hashes match the snapshot) | a drill that overshoots the bound or loses a Session fails naming the step | CUT-1a, REC-1b | consequential | runtime | Planned |

KPIs for the milestone exit: 0 undeferred parity gaps; 14 consecutive days with 0 dropped Sessions
on the first host; rollback within 60 min with 0 lost Sessions.

## M2: one place, many runners

Bar: every Session on every connected Node is reachable from one client, and a Node outage never
looks healthy. A move never runs a turn twice (S1 lands in M0).

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| N1 | Fleet view: `maia node list` and `maia session list --all-nodes` with reachability, version, update state, active Sessions, CPU load, memory and disk per Node; extends `maia dashboard`. Each reading has a timestamp and goes stale after the fleet ask deadline | CLI tests with one reachable and one unreachable local Node | both Nodes listed; a reading older than the 12 s fleet ask deadline is shown stale | the unreachable Node says `unknown`, never healthy; a frozen reading is shown stale, not live | — | read | runtime | Planned |
| MEM | Memory-pressure guard for the Node and its harnesses, with events in the monitoring stream; warn, then refuse new work, before the process is OOM-killed; thresholds are numeric settings | fixture test under a forced low-memory reading, plus the emitted event | 0 protected in-flight turns killed; 1 event per threshold crossing | a new Session or turn is refused naming the threshold | — | none | runtime | Planned |
| N2 | Private-network transport next to SSH: the Node stays on loopback; private-network reach is an explicit per-Node setting (D-230) that forwards to the loopback port, with Maia authentication on every request; SSH stays | the CLI suite through a non-loopback listener on the Linux runner | a default install has 0 non-loopback listeners; 100% of unauthenticated requests refused | a request without credentials is refused; turning reach on without confirmation is refused | D-230 | consequential | runtime | On main (#332, #335) |
| N3 | Pairing and scoped Node credentials: `maia node pair` gives a one-time code; the credential is scoped to one client and one role, revocable, and kept in the existing secret store | contract tests: pair, use, revoke | a code works 1 time and expires; 0 credential values in output or logs | a revoked or expired credential is refused before any mutation | N2 | consequential | runtime | Planned |
| N4 | Choose where a Session runs: `session create --node <id>` plus a placement preview (capacity, executor availability, login state). The person picks; no auto-placement in v1 | contract test | the preview shows 3 of 3 fields; 0 automatic placements | creating on a Node without the executor logged in is refused with the reason | N1, H6-CLI | mutation | runtime | Planned |
| N5 | Fleet events: the SDK subscribes to each connected Node and merges Session status, turn state, inbox items and Node health into one stream (D-228) with reconnect cursors, duplicate suppression and visible gaps; hook event kinds (14 today) add approvals, inbox items and Node health, carrying ids and kinds, never body content | contract tests on two test Nodes | a dropped Node shows `unknown` within 12 s of the missed ask; 0 replayed events applied twice | a gap is shown, not hidden; an approval hook payload carries an id and kind, not the approval text | N1, N3, D-228 | read | runtime | Planned |
| U1-CLI | Headless half of U1: the updater's state, pause, resume and rollback become CLI and MCP operations shown in N1 | CLI tests on a test Node; Linux-runner proof, macOS proof from the private verification until a macOS runner exists | pause stops 1 of 1 next update; a rollback writes 1 receipt | a rollback without confirmation is refused | N1 | consequential | runtime | Planned |
| U1-UI | Client half of U1: update state and controls in Desktop | Playwright at desktop and phone widths | 0 console errors | a rollback from the app shows the confirmation before it runs | U1-CLI | consequential | clients | Planned (not in goal v2) |
| S1-SAFE | Qualify `session move`: create on the destination, then archive the source; refuse during an active turn or when the source is unreachable; a worktree with uncommitted or unpushed work is refused or its branch carried, never deleted without preview and confirm; a summary move is declared as not a native-history or code transfer | the S1 tests plus the new cases on two deterministic test Nodes | 0 Sessions run in two places; a retry creates 0 duplicates | a dirty worktree refuses or carries as declared; a failure between destination create and source archive leaves the source intact | S1 | consequential | runtime | Planned |
| X1 | Skills sync: a digest-pinned skills set per Workspace whose source is a Git commit (D-234); the client fans out and each authorized Node writes its own receipt; preview, a person's confirmation, then apply; drift shows in the fleet view; a local edit is proposed upstream or flagged, never silently overwritten; an offline Node shows stale and catches up; private skills are never proposed upstream; SKL-1 extends this path with a sync option and per-machine overrides, and uses the open skills CLI (`npx skills`) as the install, update and list backend (D-249) | contract test on two test Nodes | 1 receipt per Node per apply; rollback restores the previous digest | a tampered digest on Node B is reported as drift and not used; edits on two Nodes show a conflict | N1, N3, D-234 | consequential | runtime | Planned |

## M3: zero-downtime updates

Bar: updating a Node or the Desktop app never cuts a running turn, and a bad release rolls itself
back.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| ZU1a | Harness processes outlive the Node (D-196): the new Node adopts the running harness helpers and their turns; queued messages, approvals, receipts and performed effects carry over | the upgrade suite on the Linux runner keeps a live dummy Session across a Node restart | byte-exact Session output; 1 queued message and 1 open approval survive; 0 effects repeated | a restart that drops the Session or its queued message fails the suite | — | none | runtime | Planned |
| ZU1b | Idle-aware restart: wait up to 10 minutes for idle; past that the old Node drains busy Sessions while the new one serves the rest, then hands them over. Background work may be stopped after 30 minutes with a note. Both are settings | upgrade suite | waits at most 10 minutes; background stop at 30 minutes with a note; 0 turns run twice | a background job stopped by the cap is not restarted a second time | ZU1a | none | runtime | Planned |
| ZU1c | Crash rollback: three crashes in 10 minutes after an update return to the last good release and restore its database backup; data written after the backup is kept aside and reported | crash-loop test | rollback after 3 crashes in 10 minutes; 0 writes dropped | a write made after the backup appears in the recovery report, not silently missing | — | none | runtime | Planned |
| ZU1d | Resume after a hard stop: a Session whose turn was cut resumes with a note, only if nobody wrote since; at most three automatic resumes per Session per hour; Sessions waiting on a person never resume by themselves; uncertain external effects are flagged | kill test | at most 3 automatic resumes per Session per hour | a fourth crash in the hour does not resume; an intervening write or a Session waiting on a person does not resume | — | none | runtime | Planned |
| ZU1e | Version negotiation: a client on an unsupported protocol version is refused with an update prompt, never with silent errors; mixed supported versions interoperate | contract test across two protocol versions | 0 writes before an incompatible version is refused | an incompatible client is refused with an update prompt before any mutation | — | none | runtime | Planned |
| CP1 | Canary publishes on every green main push (D-185); the macOS tarball build, the npm publish and `latest` run on hosted runners | a new canary on npm after a green main push, taken by a test Node's updater | 1 canary per green main push | a failed publish leaves the `canary` dist-tag on the previous version | Q1, Q4 | none | runtime | Blocked (hosted runners: billing hold, no new spend) |
| DU | Desktop updates itself: signed updater artifacts and a rollback (D-DU names the updater dependency); the update never stops the Node or its Sessions | a macOS runner installs N, updates to N+1 during a running turn and rolls back to N | 0 interrupted turns across the update | a bad signature refuses the update and keeps N | D1, D-DU, Q2, Q4 | none | clients | Blocked (D-DU: the updater is a new dependency; macOS runner) |

## M4: CLI and MCP control, for people and bots

Bar: anything a person does in the app, a CLI command does, and an MCP tool does where the operation
is exposed to agents. An outside bot has its own identity and role: it can propose a consequential
change but cannot confirm it.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| B2 | One per-surface exposure field for every request method. `projections` cover 124 of 212 methods: add the other 88 (execution 17, integration 12, terminal 8, node 7, project 7, run 7, session 6, others 24) and fold the eligibility table into it. Session, turn, approval, project, node, routine and webhook operations first | the protocol registry test in PR CI | 212 of 212 methods with a feature entry; 1 exposure table; the 124 current projections unchanged | a request method with no feature entry fails the test; a human-only or unsupported value without a one-line reason fails | — | none | runtime | Planned |
| B1 | MCP tools generated from the registry: the tool list and schemas already derive from `projections.coordinator` (50 tools); finish it so every tool's SDK call in `apps/cli/src/mcp/calls.ts` binds from the descriptor and each operation B2 exposes to MCP becomes a tool | the MCP parity check in PR CI | 100% of MCP-exposed operations have a tool and a call; 50 of 50 current tools kept | removing one call exits 1 naming the operation | B2, C1 | none | clients | Planned |
| B3 | Remote MCP endpoint and bot principals: Streamable HTTP on the Node, reached like the Node API (N2); `maia principal add bot <name> --role <role>`; per-principal tokens (N3); roles map to tools | contract test with an MCP client and a bot token | a bot lists 0 tools outside its role | a mutation tool returns a preview and a confirmation request, not a receipt; a revoked token is refused | N3, B1, D-231 | consequential | runtime | Planned |
| IN1 | Person inbox: per Node `inbox.list`, `show`, `respond`, `settle`, `snooze` for one principal; kinds: harness approval, question, confirmation (a Maia mutation waiting for a person), failed turn, finished Session. The SDK merges connected Nodes' inboxes; `session inbox` and `run inbox` stay agent mailboxes | CLI test on two test Nodes | 0 items of another principal shown; the receipt lands on the owning Node | an approval created on Node B is answered from `maia inbox` with A and B connected; a settled item leaves the list | N5 | consequential | runtime | Planned |
| B4 | Bot confirmation routing: a consequential action from a bot becomes a confirmation item in a person's inbox (D-180) | contract test: a bot proposes `session archive`, a person confirms from the inbox | 0 confirm grants held by bots; the receipt names both principals | a bot confirm attempt is refused; a bot creating a Session with a wider permission mode than its role is refused | B3, IN1 | consequential | runtime | Planned |
| B5 | Inbound triggers: signed webhook triggers for Routines with replay protection, dedupe, filters and a rate cap; loopback or private-network ingress only in v1 (D-232); the fired Session runs as the Routine's owner; the signing secret lives in the secret store | contract test | a valid signed call fires 1 time; 4 of 4 bad calls refused | a replay, a bad signature, a caller outside the allowed ingress and a call over the rate cap are refused | A1, D-232 | consequential | agents | Planned |
| PR1 | Pull request operations: `pr.link`, `pr.status` and `pr.watch` for a Session through a GitHub App Connection kind this slice adds (D-121, D-233): app credentials in the secret store, one installation per Workspace; the Node polls watched PRs and wakes the Session on failed checks, conflicts or comments from allow-listed authors; comment text is untrusted data; commit, push and pull-request creation stay with the harness | contract tests against recorded GitHub API fixtures; `connection` create, show and revoke for the GitHub kind | 1 wake per event; 0 Maia commands open a pull request | a comment from an author not on the allow list does not wake the Session; the same event does not wake it twice | D-233 | consequential | runtime | Planned (live use needs the owner's GitHub App registration) |
| B6 | Bot reference recipe: an always-on chat bot drives Maia through B3: list Sessions, start one, send, read, ask for a confirmation | end-to-end test with an MCP client stub against a test Node | 5 of 5 recipe steps pass | the confirmation step returns a preview, not a receipt | B3, B4 | none | clients | Planned |
| B7 | CLI qualification pass for the leaves that B6, the docs quick start and the cutover goal use (start, send, read, queue, interrupt, resume, archive, diff and every new Phase 1 command); the lead keeps the list in the CLI reference | the CLI qualification log at the recorded commit | 100% of listed leaves have a CLI test against a deterministic Node and current help text | a listed leaf without a test fails the qualification | C1 | none | clients | Planned |
| AUTH | End-to-end authorization: expired and revoked credentials, cross-principal inbox access, bot confirmation attempts, inbound triggers only under the Routine owner's authority | contract tests, each failing without its fix | 0 cases return another principal's item; 0 bot confirms accepted | an expired credential, a revoked credential and a bot confirm are each refused | N3, IN1, B4, B5 | none | runtime | Planned |

## M5: Desktop, one place for everything

Bar: a day of agent work across several Nodes needs no terminal on Desktop. Every row builds on the
existing cockpit, terminal and interaction views. Generic parts that `@vllnt/ui-native` will supply
(T2) use a marked local stand-in until then, as D2 does. M5 is not in goal v2.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| D3 | Create and rename a Workspace or Project from the app (runtime first: `container.create`, `container.rename` and Project rename have no Desktop exposure yet; B2 classifies them) | contract test and a Playwright round trip | 1 round trip each for create and rename; 0 console errors | a rename to a taken name is refused and shown | D2, B2 | consequential | clients | Planned |
| D4 | An agent waits for "Desktop restarted onto build X" (runtime first: protocol, SDK, Node, CLI) | a Session waits on a rebuilt build and wakes once it is ready | 1 wake per ready build | a build that never becomes ready ends the wait at its deadline | D1 | read | clients | Planned |
| D5 | Thread view: stream, composer with queue, steer and attachments, interrupt, approvals, diff, executor and model switch, plan mode, permission mode | Playwright at desktop and phone widths; axe | 0 console errors; 0 axe violations | an oversize attachment is refused in the composer before upload | S6, S8, H6-UI | consequential | clients | Planned |
| D6 | All Nodes in one sidebar, with status, update state and a move action | Playwright with one reachable and one unreachable Node | a move completes with 1 receipt | an unreachable Node shows unknown | N1, N5, S1 | consequential | clients | Planned |
| D7 | Inbox: approvals, questions, confirmations, failed turns, finished Sessions; settle and snooze; a native notification for a new item | Playwright plus a notification test | 1 notification per new item | a confirmation from a bot (B4) is confirmed from Desktop, never by the bot | IN1, B4 | consequential | clients | Planned |
| D8-RT | Headless half of D8: one worktree per Session; Project setup scripts run contained with a timeout; a new or changed script waits for a person's confirmation; handoff preserves dirty and untracked work | contract tests | 0 writes outside the worktree; 1 of 1 dirty files present after handoff | a changed script does not run until confirmed; a script past its timeout is stopped | S7 | consequential | runtime | Planned |
| D8-UI | Client half of D8: worktree handoff and script confirmation in Desktop | Playwright at desktop and phone widths | 0 console errors | a changed script shows the confirmation before it runs | D8-RT | consequential | clients | Planned (not in goal v2) |
| D9 | Pull requests: link, watch, wake on checks, comments and conflicts | Playwright against recorded fixtures | 1 wake per failed check | a comment from an author off the allow list shows no wake | PR1 | read | clients | Planned |

## M6: mobile, the same work from the phone

Bar: with the laptop asleep, a person reads Sessions, answers approvals and starts work from the
phone, on any connected Node. M6 is not in goal v2.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| PH1 | Mobile projection: Session list and read, send (with attachments), interrupt, approvals, questions, inbox | contract tests through the SDK client | 100% of listed operations have mobile exposure (B2; 0 today) | an operation without mobile exposure is refused by the client | B2 | read | clients | Planned |
| PH2 | Pair a phone with a Node or fleet: QR pairing (N3), revoke from Desktop | pair, then revoke | 1 pairing per code | a revoked phone is refused | N3, D-PH2 | consequential | clients | Blocked (D-PH2: the scanner module is a new dependency) |
| PH3 | Reach Nodes from the phone over the private network (a relay is under "Later") | a phone on the private network lists a Node's Sessions with its credential | 100% of requests without a credential refused | a request without a credential is refused | N2 | read | runtime | Planned |
| PH4 | Native iOS and Android builds | a macOS runner builds both; a smoke test on the iOS Simulator and Android Emulator | 2 of 2 platforms build and pass the smoke test | a failed native build fails the job | Q2, Q4 | none | clients | Blocked (macOS runner: hosted runners blocked, Q2) |
| PH4b | Install on the owner's phone | the build installs through TestFlight and the Play internal track, pairs, and lists Sessions | 2 of 2 stores install | an unpaired install lists 0 Sessions | PH4, PH2, Q5 | none | clients | Blocked (Q5: developer accounts are an owner action) |
| PH5 | Push notifications with no content in the payload | a push carries only an id; the app fetches the content from the Node over its own authenticated connection | 0 content bytes in the payload | a fetch without a credential is refused | PH2, D-PH5 | read | clients | Blocked (D-PH5: the push service is a new dependency) |
| PH6 | Approvals and questions on the phone | a harness approval created on Node B is answered from the phone | 1 receipt naming the phone's principal | a Maia confirmation is not offered on the phone in v1 | PH1, IN1 | consequential | clients | Planned |

## M7: always-on agents

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| A4 | Brief card in the inbox: a short status summary an agent posts for a person | `interaction.create` with kind `brief`; `maia inbox` shows it | 1 card per post | a brief over its size limit is refused | A2, IN1 | mutation | agents | Planned (not in goal v2) |
| A6 | Schedules: once, interval, fixed time with weekdays; timezone and DST behaviour named; interval anchoring defined; bounded catch-up after downtime; skip if still running, durable across restart; the person picks the Node; a precheck script is contained, has a timeout, and a change waits for confirmation | deterministic-clock tests for each kind | 3 of 3 kinds fire as stated; catch-up runs at most the bounded count; 0 duplicate runs | a still-running job is skipped after a restart; a changed precheck does not run until confirmed | A1, N4 | consequential | agents | Planned |
| A3 | Vault, scoped secrets: grants from the existing secret store to named Sessions, masking in every event, an access log | a secret is injected only into granted Sessions | 0 secret values in events; 1 log entry per read | a Session without a grant gets no value | D-A3 | consequential | agents | Blocked (D-A3: the hold is kept; Phase 1 ships SEC only) |
| SEC | Name-only secret requests: an agent asks for a secret by name through the inbox; the person sets the value in that Node's secret store through the CLI; events, hooks and transcripts carry only the name | contract test plus a hook-payload assertion | 0 secret values in cards, events, hooks or transcripts | an inbox answer that contains a value is refused | IN1 | consequential | agents | Planned |
| A7 | Delegation across executors and Nodes: `session spawn` gains an executor and a Node target | contract test on two test Nodes: a Claude Code parent spawns a Codex child on the second Node | 1 child result returns to its parent; 0 children left running after the parent's cancel | a child with a wider permission mode than its parent is refused | H1a, N4 | consequential | agents | Planned |
| CAP | Numeric caps on depth, fan-out and concurrency, counted across Nodes; child approvals surface at the parent | contract test | defaults depth 3 and fan-out 8; 1 child approval in the parent's inbox | the next child past a cap is refused naming the cap; raising a cap without confirmation is refused | A7 | consequential | agents | Planned |
| D-SPAWN | Cross-Node supervision (D-236): "wider" covers permission mode, Nodes, tools and budget; cancel is retried; a child whose Node is past the fleet ask deadline is marked orphaned, never assumed cancelled; children do not resume until reconciliation | contract test on two test Nodes with a dropped destination | 0 children assumed cancelled without a reply; orphan marked after the 12 s fleet ask deadline | grants wider than the parent's, or than the destination Node's own, are refused | A7, D-236 | consequential | agents | Planned |
| X2b | Maia goals: `goal.set`, `goal.show` and `goal.clear`; states active, paused, cancelled, failed, done, budget, blocked; a numbered DoD whose lines carry an evidence reference; the parent or a person marks a line done, never the child alone; a budget hit (named unit) stops the Session; a restarted Session reloads the stored goal; native goal commands pass through and are never the authority (D-235); GOAL-1 extends this with in-place update, history, templates and saved goals | contract test: a Claude Code parent spawns a Codex child with a goal | 7 states; 0 lines marked done by the child alone; 1 stored goal after restart | a budget hit stops the child; a native goal command that disagrees with the store is not treated as authority | H1a, A7, D-235 | consequential | agents | Planned |
| DRIFT | Goal-drift detection: a Session or sub-agent declares its goal and the DoD IDs it serves (X2b); the Node compares ongoing activity (changed files, commands, pull request titles, time without progress on a declared DoD line) with that declaration and emits drift, stall and waiting-for-answer states as N5 events, signed outbound hooks and IN1 inbox items carrying ids and kinds, never content; a parent or a person sends a correction or pauses the Session | contract test on a recorded replay set of on-goal, drifting, stalled and waiting Sessions | drift or stall detected within 5 minutes of the triggering activity; at most 5% false alarms on the replay set | an on-goal Session raises no drift item; a hook or inbox payload carries an id and kind, not file names, commands or text; a pause without confirmation is refused | N5, IN1, X2b | consequential | agents | Planned |

## M8: third-party extensions (D-114)

Bar: anyone can publish an extension; a person installs it with a preview and a confirmation, sees
what it may do, and disables, rolls back or archives it in one step. The design is
[Maia extensions](https://maia-os.vllnt.com/en/docs/maia-swarm/extensions): a digest-pinned package
of parts Maia already has, under seven contracts (provenance, compatibility, capability scoping,
confirmation, isolation, rollback, audit). Third-party code runs only as a tool server or a
sandboxed service whose own service account can never confirm. M8 is not in goal v2.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| S73a | Inert parts (Skills, Agent and Routine templates, rules, eval rubrics) and the `extension.*` lifecycle (install preview and confirm, enable, disable, upgrade, rollback, archive, list, show, check), with `maia extension` commands | the conformance suite for a sample extension | the install preview lists 100% of parts and writes 0 records; rollback restores the previous digest | an incompatible manifest fails closed and names what is missing | B2, D-114 | consequential | agents | Planned |
| S73b | Tool servers: admitted by digest, granted per Agent (allow, ask or off) | contract test | 1 audit record per call, with extension name, version and digest | a call outside the grant is refused | S73a, B1 | consequential | agents | Planned |
| S47b | Hard containment for extension services: a service runs under the process host's containment with no ambient filesystem, process, network or credential access, only its grants; an escape test suite (filesystem, network, process, credential, confirmation) ships with it | the escape suite on Linux and macOS runners | 5 of 5 escape cases refused; 100% of granted paths and hosts reachable | a filesystem write outside the grant is refused | — | none | runtime | Planned |
| S73c | Event sources and one sandboxed service per extension, with its own service account and exact grants | the S47b escape suite plus a disable test | disable stops the service within 1 tick; 0 confirms by a service account | the service touching anything outside its grants is refused | S73b, S47b, B5 | consequential | runtime | Planned (after S47b) |
| S73d | Third-party sources: a Git URL at an exact commit or an archive by digest; trust levels Maia verified, Reviewed, Unreviewed; a Workspace policy picks the allowed levels | contract test | a tag resolves 1 time and is pinned | a tampered archive is refused; an Unreviewed extension without an admin allowlist entry is refused | S73a, D-114 | consequential | runtime | Planned |
| S73e | Authoring: `maia extension` new, dev, test, pack and publish | `new` then `dev` gives a working local extension | 0 setup steps beyond `new` and `dev`; a saved change reloads without a prompt | a change outside the envelope asks before it reloads | S73a, S73c | none | clients | Planned |
| S61 | First Maia verified extension: GitHub (the GitHub App Connection kind, D-121), so agents stop using a person's `gh` | an agent opens a pull request through the extension | 0 personal credentials used | a call without the Connection is refused | S73a, S73b, S73c, PR1 | consequential | runtime | Planned |
| S73f | Public directory: index repository, publisher identity, review gates, a signed revocation feed | review gate and revocation tests | 0 unreviewed entries admitted | a revoked digest is disabled on a test Node | S73d | consequential | agents | Blocked (needs two independent extensions; review staffing is an owner choice) |

Open for the owner, from D-114: manifest format, where Maia's own extensions live, the signing
identity, the extension kit package, the directory's index repository, review staffing, ranking
and paid promotion.

## D0: design and shared UI (ui lane, parallel)

D0 is not in goal v2.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| D0.1 | Maia design file in Provider6: flows and boards for every milestone screen | the design lint at the named baseline | 0 unreached boards; 0 design lint errors | a board reached from no flow fails the lint | — | none | ui | Review (baseline named 14 November) |
| D0.2 | Swap the design's generic parts to the shared VLLNT UI library | the swap check through the last batch | 0 swap findings | a part with no library match is reported, not swapped | D0.1 | none | ui | Blocked (library updates are frozen until its next cut) |
| D0.4 | Frames frozen before each client slice ships (D5 to D9, PH1 to PH6) | the frame is reviewed before the client PR merges | 100% of client slices have a frozen frame | a client PR without a frozen frame is held | D0.1 | none | ui | Planned |
| T1 | Client color and spacing tokens from `@vllnt/ui-core` | theme unit test, contrast test, Playwright at desktop and phone widths | 100% of roles in light and dark; 0 console errors | a role below the contrast floor fails the test | — | none | ui | On main (#307) |
| T2 | Generic atoms from `@vllnt/ui-native` inside the Tamagui client (D-226), one component per PR, leaf-first | a parity test per swapped atom (accessibility role, focus, disabled, light and dark) | 4 of 4 parity checks per atom; the export size delta recorded | an atom that loses its accessibility role fails the parity test | T1 | none | ui | Blocked (no `@vllnt/ui-native` canary since 17 September: `npm view @vllnt/ui-native versions`) |
| S4 | Build the product screens from the frozen design once, on shared components | Playwright at desktop and phone widths; axe | 0 console errors; 0 axe violations | a screen whose operations are missing waits for protocol, SDK and Node first | T2, D0.4 | none | ui | Blocked (held by owner decision of 14 November until the ui-native canary) |

## Next up

Goal v2 sets the order: finish Phase 0 (G2, C1, DOC and the DX track), then Phase 1 as listed under
[Cutover goal v2](#cutover-goal-v2-headless-control-plane). Lanes run in parallel; gates run one at
a time. Owner actions still open: GitHub App registration (PR1 live use), the denylist CI secret
(GEN), Q4 (billing, CP1), Q5 (developer accounts), Q2 (macOS runner disk) and a numeric budget.

## Decisions and owner questions

On 18 November 2026 the owner took the recommended default for every gate below. The lead
numbered the new ones from D-228.

<!-- prettier-ignore -->
| ID | Question (new dependency or service, if any) | Blocks | Status |
|---|---|---|---|
| D-114 | Third-party extensions (pending since 22 October) | M8 | Record the owner's 10 November direction as the go on scope; in-process Node code stays rejected; open choices under M8 stay with the owner |
| D-228 (D-FLEET) | How many Nodes become one place | N5, IN1, D6 | Accepted: client fan-out, one scoped credential per Node, no control Node and no shared state plane in v1 |
| D-229 (D-H1) | Executor registry and capability contract | all of M1 | Accepted: registered ids, capability declaration, the two fallbacks |
| D-230 (D-N2) | Private-network reach with Maia authentication | N2, PH3 | Accepted: loopback bind kept, an explicit per-Node private-network setting, SSH stays, never public by default |
| D-231 (D-B3) | Remote MCP endpoint and bot principals (new dependency: MCP Streamable HTTP) | B3, B4, B6 | Accepted: reached like the Node API, per-principal tokens, roles decide tools, bots propose and people confirm |
| D-232 (D-B5) | Inbound trigger ingress | B5 | Accepted: loopback or private-network callers only in v1 |
| D-233 (D-PR1) | GitHub access for PR operations (uses the GitHub App Connection, D-121) | PR1, D9 | Accepted: polling, no inbound webhook; commit, push and pull-request creation stay with the harness. The App registration is an owner action |
| D-234 (D-X1) | Skills sync source and fan-out | X1 | Accepted: a Git commit is the source of the Workspace skills set; the client fans out; each Node writes its own receipt; only a person confirms; no control Node; private skills are not proposed upstream |
| D-235 (D-X2) | Harness commands and Maia goals | X2a, X2b | Accepted: executors declare native slash commands by version, transport and class; privilege-changing commands are refused or mapped to a Maia operation; Maia's stored goal is the authority; native goal commands are pass-through only |
| D-236 (D-SPAWN) | Cross-Node child supervision | A7 on a remote Node, X2b across Nodes, D-SPAWN | Accepted: the client, as the person or bot principal, creates the child on the destination Node, links parent and child ids, retries cancel, and marks the child orphaned after the fleet ask deadline; Nodes hold no credentials to other Nodes |
| D-237 | Executor-binding table rebuild (amends D-012) | H1a | Accepted by the lead, 18 November: `session_executor_bindings` may be rebuilt in one migration transaction that keeps every row, index and trigger; v086 does it |
| D-238 | Reach transport encryption | N2, REL-1 | Accepted by the owner, 19 November: reach keeps the current private ranges over cleartext HTTP, and its confirmation preview warns that the transport is unencrypted and fits an encrypted overlay or a trusted segment alone; before a public release, reach uses TLS or binds to the encrypted-overlay range alone (REL-1) |
| D-239 | CLI pack ceiling and help budget for the N2 leaves | N2 | Accepted by the lead, 19 November: the CLI pack envelope rises to 517 KiB (528,438 bytes measured with H1b) and the help tree budget to 77 KiB (78,317 bytes) for `maia node reach show`, `enable` and `disable`; the next raise needs its own decision |
| D-240 | CLI pack ceiling for the H1b leaves | H1b | Accepted by the lead, 19 November: the CLI pack envelope rises from 512 to 514 KiB for `session turn steer` and `session fork` (525,663 bytes measured with N1); the next raise needs its own decision |
| D-241 | CLI pack ceiling for the executor scope | H2 | Accepted by the lead, 19 November: the CLI pack envelope rises from 517 to 518 KiB for the H2 executor ids: the protocol executor-id scope (529,557 bytes measured with N2) and the client imports of the ids that follow it (+316 bytes measured); the next raise needs its own decision |
| D-242 | Public docs and the changelog live in this repository | DOCS-1 | Accepted by the owner, 19 November: public docs are authored as MDX in `docs/` and `CHANGELOG.md` sits at the root; the docs site imports both per release tag and copies nothing by hand; this replaces the rule that public docs and the changelog live on the site (D-227) |
| D-243 | Agent work board model | BRD-1 | Accepted by the lead, 19 November: the board extends the Run ledger on the Workspace's home Node; paths, threads, task states and leases as in BRD-1a; private by default; no hosted service and no new dependency. BRD-1a builds the `board` protocol scope (records, a path grammar, seven task states, actors as `<agent> via <principal>`, and `board_limit_exceeded`) and migration v087, which makes every Run ledger task a thread in the path `runs` of its Workspace's board (the root message is the objective, both share the task's id) while the ledger tables and reads stay as they were; a ledger state reads on the board as blocked to waiting, ready to ready, active to claimed, succeeded to completed and stopped to failed. Message limits default to 16 KiB, 10 links and 64 labels, each settable from 1 to 4 times its default (64 KiB, 40, 256), and every board string and array has a maximum |
| D-244 | Retired private planning pages | IMG-1, REC-1, SLEEP-1, COST-1, POL-1, CAS-1, ENT-1 | Accepted by the owner, 19 November: necessary planned work from those pages moves into this roadmap and the DoD ledger, with testable DoD and no third-party product names; the pages are not a source of truth |
| D-245 | Additional agent CLI executors | PRV-1, H4 | Accepted by the owner, 19 November: adapters for additional headless agent CLIs, starting with the first catalogued CLI that is not yet an executor, plus a shared conformance suite, move into this roadmap and the DoD ledger, with testable DoD and no third-party product names; H4 stays the generic ACP path and is unblocked for CLIs in this milestone that speak it |
| D-246 | Import from other apps | IMP-1 | Accepted by the owner, 19 November: a one-command import, with dry-run, hash-verified round-trip, idempotent re-import, rollback, no secret values in plain text, and a report of anything not importable, from the desktop chat apps and the session-manager app people already use, moves into this roadmap and the DoD ledger, with testable DoD and no third-party product names |
| D-247 | Dogfood cutover to Maia headless | CUT-1 | Accepted by the owner, 19 November: after the Goal v2 Phase 1 exit, our own development moves from the current external session-manager app to Maia headless, starting with the repository managers on the first private host that already runs them, with a parity checklist, a measured window with no dropped Sessions, and a rollback path |
| D-248 | In-place goal update, templates and saved goals | GOAL-1 | Accepted by the owner, 19 November: a one-command update of the active goal (automatic clear then apply, with atomic rollback if apply fails, the Session and its history kept), plus versioned history, templates and a separate saved-goal library, moves into this roadmap and the DoD ledger, with testable DoD and no third-party product names |
| D-249 | Skills backend (new dependency: the open skills CLI (`npx skills`)) | SKL-1, X1 | Accepted by the owner, 19 November: `maia skills` uses the open skills CLI (`npx skills`) as the only install, update and list backend and does not invent a registry or format; X1 remains the Workspace skills sync path (D-234); first-party Maia skills are generated from or checked against the CLI reference |
| D-H4 | ACP support (new dependency: the ACP protocol and its official TypeScript SDK) | H4 | Deferred: reopen only if a Node must drive a harness other than Claude Code or Codex |
| D-X3 | Computer-use and browser tools (new external CLIs) | X3 | Deferred to a later phase of the goal |
| D-DU | Desktop updater trust model (new dependency: the Tauri updater plugin) | DU | Signed artifacts, rebuilt bundles only, no remote web bundles, no staged rollout (not in goal v2) |
| D-PH2 | QR pairing on the phone (new dependency: an Expo camera or barcode module) | PH2 | Accept (not in goal v2) |
| D-PH5 | Push notifications with no content (new dependency: Expo push service and module) | PH5 | Accept id-only payloads; the push account is an owner action (not in goal v2) |
| D-A3 | Scoped secret grants | A3 | Hold kept: Phase 1 ships name-only requests (SEC) only; no secret value in an inbox, reply, event or hook |
| D-219, D-222 | Shared-state plane (a database service) and web client with phone notifications, both proposed | later only | Keep proposed; no milestone depends on them; D-PH5 supersedes D-222 in part |
| D-224 | Agent memory and confirmation rules (proposed) | S6 | Accepted in part: the interrupt-needs-confirmation rule S6 reuses; memory stays under Later |
| D-226 | `@vllnt/ui-native` atoms inside the Tamagui client | T2 | Accepted 9 November; the `apps/client/AGENTS.md` amendment lands with the first swap |
| D-250 | Changelog written at the canary tag | DOCS-1c | Accepted by the lead, 19 November: main is protected, so the canary release job renders the new heading into `CHANGELOG.md` on top of the main commit it publishes, makes one commit with only that change, tags that commit `v<version>` and pushes only the tag; the GitHub release is created on the tag. The next canary takes the previous tag's `CHANGELOG.md` as its base. `CHANGELOG.md` on main holds the title, the Keep a Changelog preamble and an empty `## [Unreleased]`, so it never holds a release heading |
| D-251 | The unwired `maia.config/v1alpha1` document is deleted | CFG-1a | Accepted by the lead, 19 November: nothing read the document, so it is deleted and wires nothing; `@maiaos/agent` owns the one Effect Schema for `config.toml`, and the Node and the agent parse through it; the JSON Schema the release publishes comes from that schema |
| D-252 | CLI pack and help budgets for the executors and Session switch leaves | H6-CLI | Accepted by the lead, 19 November: the CLI pack envelope rises from 518 to 522 KiB (534,318 bytes measured) and the unpacked ceiling from 1600 to 1603 KiB (1,640,556 bytes measured) for `executors list`, `executors show` and `session switch`; the node help page budget rises to 3,200 bytes and the tree help budget to 78 KiB; the next raise needs its own decision |
| D-253 | One spelling per CLI concept, with one-canary aliases | CLI-1a | Accepted by the lead, 19 November: `--harness` (ids from the executor registry, as CLI-1d specifies), `--owner`, `--node`, `--effort` and `--text` are the only spellings of their concepts; `--executor`, `--message`, `--thinking` and `-ne` keep working for one canary through one deprecated-spelling table rewritten before parsing; the CLI pack envelope rises from 522 to 523 KiB (534,766 bytes measured) and the unpacked ceiling from 1603 to 1604 KiB (1,641,743 bytes); the next raise needs its own decision |
| Q1 | Canary publish route (npm trusted publishing needs hosted runners) | CP1 | Partly settled by #306: Linux jobs on the Linux pool; the macOS build, npm publish and `latest` stay hosted |
| Q2 | macOS runner disk | DU, PH4 | Free about 25 GB |
| Q4 | Hosted-runner billing (spend) | CP1, DU, PH4, macOS CI | The owner keeps no new spend (14 and 18 November); the hosted jobs stay blocked until billing returns or a macOS runner exists |
| Q5 | Apple developer and Google Play accounts (spend, accounts) | PH4b, PH5 | Owner action; recommended: one organization account each |

The lead assigns D-numbers as slices start; the next free number is D-254.

## Later, gated

Each track starts only when its gate is met and then needs its own slices and checks.

- **Shared-state plane (D-219):** after a self-hosted spike passes its limits; unlocks the web
  client (D-222), teams, enterprise and federation.
- **Manager thread:** after M4 and M7. **Chat channels as clients, A2A peers:** after B3 and B4.
- **Relay for phones off the private network** (a hosted service, needs owner approval).
  **Over-the-air phone updates:** after ZU1e and an update-server decision. **Phone confirmations
  of Maia mutations:** after a trusted-confirmation design for phones.
- **Previews and devices:** after D5. **Customise Maia (layout diffs, revert):** after M5.
- **Agent memory (D-224):** after A2 and a person-approval flow.
- **Move from an unreachable Node:** after S1 and a fencing epoch per Session. **Automatic
  placement of new Sessions:** after N4 is in daily use.

### COST-1: Usage and cost ledger (after H6-CLI)

Bar: every turn records usage in named units, a person can read usage per Session and per agent, and
an optional cap stops new work when reached.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| COST-1a | Per-turn usage journal (named units only, never prompt text) and `maia usage show` for a Session, an agent and a window | contract test on 2 Sessions | 100% of settled turns have a usage row; 1 CLI view per scope | a row with prompt text or a secret-shaped value fails the test naming the field, never the value | H6-CLI | none | runtime | Planned |
| COST-1b | Optional cap: a numeric setting stops new turns when the window total reaches it; in-flight turns finish | contract test with a cap of 1 unit | 1 refusal after the cap; 0 in-flight turns cut | raising the cap without confirmation is refused | COST-1a | consequential | runtime | Planned |

### POL-1: Policy dry-run and explain (after CAP)

Bar: every grant decision can be explained, and a dry-run mode reports whether a call would be
denied, without doing the call.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| POL-1a | Every deny and allow names the rule, the principal, the resource and the revision; `maia policy explain` prints that record | contract test on 3 calls (allow, deny, cap) | 3 of 3 explanations name rule and revision | a deny without a named rule fails the test | CAP | none | runtime | Planned |
| POL-1b | `--dry-run` on policy-checked commands reports would-deny or would-allow and writes nothing | contract test | 0 mutations under dry-run; 1 would-deny on a planted wider grant | a dry-run that writes a receipt fails | POL-1a | none | runtime | Planned |

### CAS-1: Config-as-code plan and apply (after CFG-1g and X1)

Bar: a `.maia` document can be planned, applied and rolled back, and drift against the last applied
digest is visible. Skills sync (X1) stays the skills source; this is the general document path.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| CAS-1a | `maia config plan` against a digest-pinned document lists every change and writes nothing; `apply` after confirmation writes a receipt; `rollback` restores the previous digest | contract test with a two-revision document | 1 preview with 0 writes; 1 receipt per apply; rollback restores digest 1 | a tampered digest is refused; a second apply of the same digest is a no-op | CFG-1g, X1 | consequential | runtime | Planned |
| CAS-1b | Drift: a local edit or a failed apply appears in the fleet view as drift, never as a silent overwrite | contract test on 2 Nodes | 1 drift event within 12 s; 0 silent overwrites | an unapplied edit that disappears fails the test | CAS-1a, N1 | none | runtime | Planned |

### ENT-1: Typed records (after the shared-state plane, D-219)

Bar: a Workspace can store typed records with a schema, revision and owner, and changes emit events.
Domain objects already in the Node are not this generic store.

<!-- prettier-ignore -->
| ID | Slice | Check | KPI target | Failure path | Depends | Mutation | Lane | State |
|---|---|---|---|---|---|---|---|---|
| ENT-1a | Schema register, create, update, show and list for one record type, with revision checks and owner | contract test | 1 successful update per revision; 0 lost fields | a stale revision is refused; an unknown field is refused naming it | D-219 | consequential | runtime | Planned |
| ENT-1b | Every mutation emits an event with id and type only; a watch cursor replays without duplicates | contract test | 1 event per mutation; 0 duplicates on replay | a payload with record content fails the test naming the field | ENT-1a, N5 | none | runtime | Planned |

## Not now

- Terminal-multiplexer parity; automatic reassignment of Sessions between Nodes (moves are
  explicit and confirmed).
- Extension code inside the Node process, and extension-defined operations, Connection kinds or
  client views (D-114). Executors stay a static registry (H1a).
- Public exposure of a Node, the MCP endpoint or trigger ingress by default.
- Windows runners, guest or share links, secrets typed on the phone, source hosts other than GitHub,
  user-registered MCP servers per Session.

## Release

Canary only (D-202, D-185); there is no LTS or stable channel. The owner confirms, moves or
withdraws the dated targets at M0 exit: readiness for external users in mid-December 2026, and
open source in January 2027 on canary. CP1 gates both: no canary has reached npm since 5 November.
Private verification uses a local build of a recorded origin/main commit; it is not a second
channel and does not clear CP1.
