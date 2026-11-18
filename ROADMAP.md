# Maia roadmap

Status: ready to develop, 17 November 2026 (origin/main b87813b4). Each slice names its check,
dependencies, lane and state. Decisions are in the
[decision log](https://maia-os.vllnt.com/en/docs/decisions). This file (D-227) replaces the 4 November
roadmap on the Maia site and the 10 November review draft. A pull request that changes the status of
a slice updates this file in the same pull request.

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
- The Node binds to loopback by default. Tailnet reachability never replaces Maia authentication;
  nothing is publicly exposed by default.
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
2. **The slice's own check passes,** including one failure path (and a test that fails without the
   fix, for a bug fix).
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
on each Node they connect to. There is no control Node and no shared state plane in v1 (D-FLEET).

## Order

M0 lands the work in flight. M1 to M4 run in parallel in different lanes. M5 and M6 project the
operations of M1 to M4; M7 needs IN1, B5 and N4; M8 needs B2, B1 and S47b. D0 design runs in
parallel and freezes each screen before its client slice.

## M0: land the work in flight

<!-- prettier-ignore -->
| ID | Slice | Check | Depends | Lane | State |
|---|---|---|---|---|---|
| G1 | Gates survive a loaded host: headroom off in tests, calm resource readings in the remote test home | `pnpm check:changed` green at host load 8 to 16; the guard test fails when a built-Node spawn misses the helper | — | runtime | On main (#302, #303) |
| HRB | Hang guards: the lint-policy child has a 30 s limit; a hung Skills CLI ends at the host wall limit | `pnpm check:changed` green; `scripts/quality/lint-policy.test.mjs` and the Skills list integration test pass | — | runtime | On main (#305) |
| G2 | The gate refuses to start below 8 GB available and shows the number | at 7 GB it refuses with the number; `MAIA_GATE_MIN_AVAILABLE_GB=0` overrides it; `dev:worktree create` branches from origin/main with no group-writable files | G1 | runtime | Planned |
| D1 | Desktop self-build loop: build identity, ready record, a follower that rebuilds and reloads, rollback to the last ready build | desktop unit and follower tests; the Linux acceptance run on the final head | — | clients | On main (source candidate) |
| A1 | A Routine runs a Project agent (the template's `agentId` on `routine create`) | contract test; after the next tick `routine show` lists the fire's Session, which records the agent's revision | — | agents | On main (source candidate) |
| A2 | Standing agent: `mode: continue` fires into one Session | two fires land in one Session; a fire while the previous fire's turn is unsettled is skipped as an overlap, so a turn never runs twice | A1 | agents | On main (source candidate) |
| D2 | Sidebar: Workspaces, then Projects, then Sessions | `playwright test --project=desktop-chromium e2e/sidebar.spec.ts` 14/14 (loading, unreachable and no-Desktop states included); 0 sidebar renders on j/j/k | D1 | clients | On main (source candidate) |
| S1 | `maia session move <session> --to-node <node>`: preview, seed from a summary, archive the source | with two deterministic Nodes: dry-run writes nothing; happy path; refusal during an active turn; refusal when the source Node is unreachable; idempotent retry | — | runtime | On main (source candidate) |
| C1 | CLI parity: every request method has a CLI usage or a written exemption | `node scripts/quality/registry-parity.mjs` fails on a method with neither; dropping one usage proves it | — | clients | Planned |
| DOC | The decision log carries D-206 to D-227 with real status (the site copy ends at D-205); component READMEs match the code; links to old site roadmap sections (docs/benchmarks.md, docs/development.md, docs/effect.md, docs/source-organization.md, services/node/AGENTS.md) point at ROADMAP.md | a script compares each README count with the registry and fails on a mismatch (the Desktop README says 73 operations; the allowlist has 78) | — | runtime | Planned |

M0 exits when every row is On main and the gate queue is empty. "Review (landing)" means the work
is built on a local branch that is not yet pushed.

## M1: meta harness, any harness on one contract

Bar: a native harness is one adapter folder (`services/node/src/harness/<name>/`) plus the H7
checklist; an ACP agent is one registry entry. The UI and policy never branch on a harness name;
clients take labels and capabilities from `executors.list`.

<!-- prettier-ignore -->
| ID | Slice | Check | Depends | Lane | State |
|---|---|---|---|---|---|
| H1a | Executor registry: `ExecutorKind` becomes a registered id (the `session.spawn` harness values join it); each executor declares capabilities (turn start, interrupt, steer, queue, streaming, tools and MCP, approvals, plan mode, context handoff, fork, resume, policy enforcement). Adapter interface in `services/node/src/harness/registry/`; no method without an M1 consumer | registry contract tests; a lint rule fails on a harness-name literal outside `harness/<name>/` and the registry; a test-only executor runs a full turn through the CLI | D-H1 | runtime | Planned |
| H1b | Fallbacks for a missing capability: steer by interrupt-and-restart (a person sees which was used), fork by context handoff | the test executor without native steer or fork takes each fallback; an undeclared capability call fails naming the executor and capability | H1a | runtime | Planned |
| H2 | Claude Code and Codex move onto the contract; the executor ternary in `run-desktop-node.ts` goes; capabilities are reported truthfully, and only permission modes the harness enforces are offered | existing Claude and Codex suites green; the harness-literal lint is at 0; the 89 non-test files naming an executor literal drop to the registry and the adapters | H1a | runtime | Planned |
| H3 | Replay-fixture test kit: harness runs recorded locally for shared scenarios (simple, multi-turn, queued turn, interrupt, steer, resume, tool call, approval, fork), redacted of paths, tokens, hostnames and prompt text; CI only replays | every registered executor runs every scenario; a missing capability takes the declared fallback and an undeclared gap fails; a secret-and-path scan fails on an unredacted fixture | H1b | runtime | Planned |
| H4 | ACP executor: one generic adapter; a registry entry gives binary discovery, args, environment, login check and permission-mode mapping. CI uses a Maia-owned ACP stub agent; one real agent (named in D-H4) is recorded for H3 | the stub and the recorded agent pass H3 with zero adapter code; removing an entry removes it from `maia executors list` | H3, D-H4 | runtime | Blocked (D-H4: the ACP SDK is a new dependency) |
| H5 | Pi executor: Pi (official `@earendil-works/pi-*` packages, out of process) as a registered executor, replacing the separate `session.spawn` Pi path | `maia session create --executor pi` runs a Pi turn and passes H3 | H3 | agents | Planned |
| H6 | `maia executors list` and `show`, and client pickers: per connection the login state, models and usage or rate-limit readings; plan mode where declared; a per-Session executor, model and connection switch where the capability allows | contract tests; the Desktop picker shows only declared capabilities; two connections for one executor are both listed and selectable | H1a | clients | Planned |
| H7 | "Add a harness" guide and check: registration points for a native harness (adapter folder, registry entry, H3 fixtures, docs page) or an ACP agent (registry entry, H3 fixtures) | the check script fails when a point is missing for any registered executor | H2, H3 | runtime | Planned |
| S6 | Steer a running turn: `turn.steer`, native where declared, otherwise interrupt-and-restart, which needs a confirmation because it discards in-flight work (the D-224 rule) | H3 steer scenario on Claude and Codex; a steer on an idle Session refuses; the fallback asks for confirmation | H1b | runtime | Planned |
| S7 | Fork a Session: `session.fork` at a turn, native or by context handoff, with a new worktree from the checkpoint | contract test; the fork has its own worktree and history up to the fork point; the source is untouched | H1b | runtime | Planned |
| S8 | Attachments on a turn: files and images on `turn.send` (size cap, type allow-list, stored per Session, passed through when supported) | contract test; an oversize file refuses before upload | H1a | runtime | Planned |

## M2: one place, many runners

Bar: every Session on every connected Node is reachable from one client, and a Node outage never
looks healthy. A move never runs a turn twice (S1 lands in M0).

<!-- prettier-ignore -->
| ID | Slice | Check | Depends | Lane | State |
|---|---|---|---|---|---|
| N1 | Fleet view: `maia node list` and `maia session list --all-nodes` with reachable, version, update state, active Sessions and load per Node; extends `maia dashboard`. An unknown Node shows as unknown, never healthy | one reachable and one unreachable Node: the list shows both and the unreachable one says `unknown` | — | runtime | Planned |
| N2 | Tailnet transport next to SSH: the Node stays on loopback; tailnet reach is an explicit per-Node setting (D-N2) that forwards to the loopback port, with Maia authentication on every request; SSH stays | a default install listens only on loopback; turning tailnet reach on needs a confirmation and writes a receipt; the CLI suite passes through a non-loopback listener on the Linux runner; a request without credentials is refused | D-N2 | runtime | Planned |
| N3 | Pairing and scoped Node credentials: `maia node pair` gives a one-time code; the credential is scoped to one client and one role, revocable, and kept in the existing secret store | pair, use, revoke, then refused; a code is single-use and expires; the credential never appears in output or logs | N2 | runtime | Planned |
| N4 | Choose where a Session runs: `session create --node <id>` plus a placement preview (capacity, executor availability, login state). The person picks; no auto-placement in v1 | contract test; creating on a Node without the executor logged in refuses with the reason | N1, H6 | runtime | Planned |
| N5 | Fleet events: the SDK subscribes to each connected Node and merges Session status, turn state, inbox items and Node health into one stream (D-FLEET); hook event kinds (14 today) grow to include approvals, inbox items and Node health | a client connected to Nodes A and B sees a turn on B finish; a dropped Node shows `unknown` within the fleet ask deadline (12 s today) | N1, N3, D-FLEET | runtime | Planned |
| U1 | Update control from one place: the updater's state, pause, resume and rollback become operations shown in N1, the CLI, MCP and Desktop | contract tests; pause stops the next update on a test Node; rollback needs a confirmation and writes a receipt | N1 | runtime | Planned |

## M3: zero-downtime updates

Bar: updating a Node or the Desktop app never cuts a running turn, and a bad release rolls itself
back.

<!-- prettier-ignore -->
| ID | Slice | Check | Depends | Lane | State |
|---|---|---|---|---|---|
| ZU1a | Harness processes outlive the Node (D-196): the new Node adopts the running harness helpers and their turns; queued messages carry over | the upgrade suite keeps a live dummy Session byte-exact across a Node restart, on the Linux runner | — | runtime | Planned |
| ZU1b | Idle-aware restart: wait up to 10 minutes for idle; past that the old Node drains busy Sessions while the new one serves the rest, then hands them over. Background work is held up to 30 minutes, then stopped with a note. Both are settings | a turn running during the update finishes on the old Node and its Session moves to the new one; nothing runs twice | ZU1a | runtime | Planned |
| ZU1c | Crash rollback: three crashes in 10 minutes after an update return to the last good release and restore its database backup | a forced crash loop rolls back and the restored Node serves its Sessions | — | runtime | Planned |
| ZU1d | Resume after a hard stop: a Session whose turn was cut resumes with a note, only if nobody wrote since; at most three automatic resumes per Session per hour; Sessions waiting on a person never resume by themselves | kill test: one resume with a note; a fourth crash within the hour does not resume | — | runtime | Planned |
| ZU1e | Version negotiation: a client on an unsupported protocol version is refused with an update prompt, never with silent errors | contract test across two protocol versions | — | runtime | Planned |
| CP1 | Canary publishes on every green main push (D-185); the macOS tarball build, the npm publish and `latest` run on hosted runners | a new canary on npm after a green main push, taken by a test Node's updater | Q1, Q4 | runtime | Blocked (hosted runners: billing hold, no new spend) |
| DU | Desktop updates itself: signed updater artifacts and a rollback (D-DU names the updater dependency); the update never stops the Node or its Sessions | a macOS runner installs N, updates to N+1 during a running turn (the turn finishes) and rolls back to N | D1, D-DU, Q2, Q4 | clients | Blocked (D-DU: the updater is a new dependency; macOS runner) |

## M4: CLI and MCP control, for people and bots

Bar: anything a person does in the app, a CLI command does, and an MCP tool does where the operation
is exposed to agents. An outside bot has its own identity and role: it can propose a consequential
change but cannot confirm it.

<!-- prettier-ignore -->
| ID | Slice | Check | Depends | Lane | State |
|---|---|---|---|---|---|
| B2 | One per-surface exposure field for every request method. `projections` cover 124 of 212 methods: add the other 88 (execution 17, integration 12, terminal 8, node 7, project 7, run 7, session 6, others 24) and fold the eligibility table into it. Session, turn, approval, project, node, routine and webhook operations first | a test fails for a request method with no feature entry; no hand-kept eligibility table remains; each human-only or unsupported value has a one-line reason; the 124 current projections are unchanged | — | runtime | Planned |
| B1 | MCP tools generated from the registry: the tool list and schemas already derive from `projections.coordinator` (50 tools); finish it so every tool's SDK call in `apps/cli/src/mcp/calls.ts` binds from the descriptor and each operation B2 exposes to MCP becomes a tool | the parity check fails when an MCP-exposed operation has no tool or call; all 50 current tools are still tools | B2, C1 | clients | Planned |
| B3 | Remote MCP endpoint and bot principals: Streamable HTTP on the Node, reached like the Node API (N2); `maia principal add bot <name> --role <role>`; per-principal tokens (N3); roles map to tools | an MCP client with a bot token lists only its role's tools; a mutation tool returns a preview and a confirmation request, not a receipt; a revoked token is refused | N3, B1, D-B3 | runtime | Blocked (D-B3: the transport is a new dependency) |
| IN1 | Person inbox: per Node `inbox.list`, `show`, `respond`, `settle`, `snooze` for one principal; kinds: harness approval, question, confirmation (a Maia mutation waiting for a person), failed turn, finished Session. The SDK merges connected Nodes' inboxes; `session inbox` and `run inbox` stay agent mailboxes | an approval created on Node B shows in `maia inbox` with A and B connected and is answered there, with the receipt on B; another principal's item is never shown; a settled item leaves the list | N5 | runtime | Planned |
| B4 | Bot confirmation routing: a consequential action from a bot becomes a confirmation item in a person's inbox (D-180) | a bot proposes `session archive`; a person confirms from the inbox; the receipt names both; a bot never holds a confirm grant; a bot creating a Session with a wider permission mode than its role is refused | B3, IN1 | runtime | Planned |
| B5 | Inbound triggers: signed webhook triggers for Routines with replay protection, dedupe, filters and a rate cap; loopback or tailnet ingress only in v1 (D-B5); the fired Session runs as the Routine's owner; the signing secret lives in the secret store | a valid signed call fires once; a replay, a bad signature and a call over the rate cap are refused | A1, D-B5 | agents | Planned |
| PR1 | Pull request operations: `pr.link`, `pr.status` and `pr.watch` for a Session through a GitHub App Connection kind this slice adds (D-121; none exists on main yet): app credentials in the secret store, one installation per Workspace; the Node polls watched PRs and wakes the Session on failed checks, comments or conflicts | contract tests against a recorded GitHub API; `connection` create/show/revoke for the GitHub kind; a watched PR with a failed check wakes its Session once | D-PR1 | runtime | Planned |
| B6 | Bot reference recipe: an always-on chat bot drives Maia through B3: list Sessions, start one, send, read, ask for a confirmation | an end-to-end test with an MCP client stub runs the recipe against a test Node | B3, B4 | clients | Planned |
| B7 | CLI qualification pass for the leaves that B6, the docs quick start and the M5 flows call; the lead keeps the list in the CLI reference | each listed leaf has a CLI test against a deterministic Node and current help text; Implemented follows the release gates | C1 | clients | Planned |

## M5: Desktop, one place for everything

Bar: a day of agent work across several Nodes needs no terminal on Desktop. Every row builds on the
existing cockpit, terminal and interaction views. Generic parts that `@vllnt/ui-native` will supply
(T2) use a marked local stand-in until then, as D2 does.

<!-- prettier-ignore -->
| ID | Slice | Check | Depends | Lane | State |
|---|---|---|---|---|---|
| D3 | Create and rename a Workspace or Project from the app (runtime first: `container.create`, `container.rename` and Project rename have no Desktop exposure yet; B2 classifies them) | contract test and a Playwright round trip | D2, B2 | runtime, then clients | Planned |
| D4 | An agent waits for "Desktop restarted onto build X" (runtime first: protocol, SDK, Node, CLI) | a Session waits on a rebuilt build and wakes once it is ready | D1 | runtime, then clients | Planned |
| D5 | Thread view: stream, composer with queue, steer and attachments, interrupt, approvals, diff, executor and model switch, plan mode, permission mode | Playwright at desktop and phone widths; 0 console errors; axe clean | S6, S8, H6 | clients | Planned |
| D6 | All Nodes in one sidebar, with status, update state and a move action | an unreachable Node shows unknown; a move from the UI completes, with a receipt | N1, N5, S1 | clients | Planned |
| D7 | Inbox: approvals, questions, confirmations, failed turns, finished Sessions; settle and snooze; a native notification for a new item | a confirmation from a bot (B4) is confirmed from Desktop; a new item raises one notification | IN1, B4 | clients | Planned |
| D8 | Worktree handoff and Project setup scripts (runtime first: the script runs contained, and a new or changed script needs a confirmation) | a Session continues in a new worktree on a new branch; a changed setup script waits for confirmation before it runs | S7 | runtime, then clients | Planned |
| D9 | Pull requests: link, watch, wake on checks, comments and conflicts | a watched PR wakes its Session on a failed check | PR1 | clients | Planned |

## M6: mobile, the same work from the phone

Bar: with the laptop asleep, a person reads Sessions, answers approvals and starts work from the
phone, on any connected Node.

<!-- prettier-ignore -->
| ID | Slice | Check | Depends | Lane | State |
|---|---|---|---|---|---|
| PH1 | Mobile projection: Session list and read, send (with attachments), interrupt, approvals, questions, inbox | every operation on that list has mobile exposure (B2; 0 today); contract tests through the SDK client | B2 | clients | Planned |
| PH2 | Pair a phone with a Node or fleet: QR pairing (N3), revoke from Desktop | pair, then a revoked phone is refused | N3, D-PH2 | clients | Blocked (D-PH2: the scanner module is a new dependency) |
| PH3 | Reach Nodes from the phone over the tailnet (a relay is under "Later") | a phone on the tailnet lists a Node's Sessions with its credential; without one the request is refused | N2 | runtime | Planned |
| PH4 | Native iOS and Android builds | a macOS runner builds both; a smoke test on the iOS Simulator and Android Emulator | Q2, Q4 | clients | Blocked (macOS runner: hosted runners blocked, Q2) |
| PH4b | Install on the owner's phone | the build installs through TestFlight and the Play internal track, pairs, and lists Sessions | PH4, PH2, Q5 | clients | Blocked (Q5: developer accounts are an owner action) |
| PH5 | Push notifications with no content in the payload | a push carries only an id; the app fetches the content from the Node over its own authenticated connection | PH2, D-PH5 | clients | Blocked (D-PH5: the push service is a new dependency) |
| PH6 | Approvals and questions on the phone | a harness approval created on Node B is answered from the phone and the receipt names the phone's principal; Maia confirmations stay on the CLI and Desktop in v1 | PH1, IN1 | clients | Planned |

## M7: always-on agents

<!-- prettier-ignore -->
| ID | Slice | Check | Depends | Lane | State |
|---|---|---|---|---|---|
| A4 | Brief card in the inbox: a short status summary an agent posts for a person | `interaction.create` with kind `brief`; `maia inbox` shows it | A2, IN1 | agents | Planned |
| A6 | Schedules: once, interval, fixed time with weekdays, catch-up after downtime, skip if still running, pick the Node | each kind fires as stated in deterministic-clock tests; a missed run catches up once | A1, N4 | agents | Planned |
| A3 | Vault, scoped secrets: grants from the existing secret store to named Sessions, masking in every event, an access log | a secret is injected only into granted Sessions, masked in every event, and each read is logged | D-A3 | agents | Blocked (D-A3: design and security review first; secrets are an owner hold) |
| A7 | Delegation across executors and Nodes: `session spawn` gains an executor and a Node target | a child result returns to its parent; cancelling the parent cancels the children; a child with a wider permission mode than its parent is refused | H1a, N4 | agents | Planned |

## M8: third-party extensions (D-114)

Bar: anyone can publish an extension; a person installs it with a preview and a confirmation, sees
what it may do, and disables, rolls back or archives it in one step. The design is
[Maia extensions](https://maia-os.vllnt.com/en/docs/maia-swarm/extensions): a digest-pinned package
of parts Maia already has, under seven contracts (provenance, compatibility, capability scoping,
confirmation, isolation, rollback, audit). Third-party code runs only as a tool server or a
sandboxed service whose own service account can never confirm.

<!-- prettier-ignore -->
| ID | Slice | Check | Depends | Lane | State |
|---|---|---|---|---|---|
| S73a | Inert parts (Skills, Agent and Routine templates, rules, eval rubrics) and the `extension.*` lifecycle (install preview and confirm, enable, disable, upgrade, rollback, archive, list, show, check), with `maia extension` commands | the conformance suite passes for a sample extension; an install preview lists every part and writes nothing; an incompatible manifest fails closed and names what is missing; rollback restores the previous digest | B2, D-114 | agents | Planned |
| S73b | Tool servers: admitted by digest, granted per Agent (allow, ask or off) | a tool reaches only Agents granted it; a call outside the grant is refused; each call is audited with extension name, version and digest | S73a, B1 | agents | Planned |
| S47b | Hard containment for extension services: a service runs under the process host's containment with no ambient filesystem, process, network or credential access, only its grants; an escape test suite (filesystem, network, process, credential, confirmation) ships with it | every case in the escape suite is refused on Linux and macOS runners; a granted path or host stays reachable | — | runtime | Planned |
| S73c | Event sources and one sandboxed service per extension, with its own service account and exact grants | the S47b escape suite passes; the service touches only what its grants allow and cannot confirm; disable stops it at once | S73b, S47b, B5 | runtime | Planned (after S47b) |
| S73d | Third-party sources: a Git URL at an exact commit or an archive by digest; trust levels Maia verified, Reviewed, Unreviewed; a Workspace policy picks the allowed levels | an Unreviewed extension needs an admin allowlist entry; a tag resolves once and is pinned; a tampered archive is refused | S73a, D-114 | runtime | Planned |
| S73e | Authoring: `maia extension` new, dev, test, pack and publish | `new` then `dev` gives a working local extension with no other setup; a saved change within the envelope reloads without a prompt | S73a, S73c | clients | Planned |
| S61 | First Maia verified extension: GitHub (the GitHub App Connection kind, D-121), so agents stop using a person's `gh` | an agent opens a pull request through the extension, never a personal credential; PR1 uses the same Connection | S73a to S73c, PR1 | runtime | Planned |
| S73f | Public directory: index repository, publisher identity, review gates, a signed revocation feed | the review gate admits nothing unreviewed; a revoked digest is disabled on a test Node | S73d, two independent extensions | agents | Blocked (needs two independent extensions; review staffing is an owner choice) |

Open for the owner, from D-114: manifest format, where Maia's own extensions live, the signing
identity, the extension kit package, the directory's index repository, review staffing, ranking
and paid promotion.

## D0: design and shared UI (ui lane, parallel)

<!-- prettier-ignore -->
| ID | Slice | Check | Depends | Lane | State |
|---|---|---|---|---|---|
| D0.1 | Maia design file in Provider6: flows and boards for every milestone screen | every kept board is reached from a flow (0 unreached); the design lint reports 0 errors at the named baseline | — | ui | Review (baseline named 14 November) |
| D0.2 | Swap the design's generic parts to the shared VLLNT UI library | the swap check is clean through the last batch | D0.1 | ui | Blocked (library updates are frozen until its next cut) |
| D0.4 | Frames frozen before each client slice ships (D5 to D9, PH1 to PH6) | the frame is reviewed before the client PR merges | D0.1 | ui | Planned |
| T1 | Client color and spacing tokens from `@vllnt/ui-core` | theme unit test (every role, light and dark), contrast test, Playwright at desktop and phone widths, 0 console errors | — | ui | On main (#307) |
| T2 | Generic atoms from `@vllnt/ui-native` inside the Tamagui client (D-226), one component per PR, leaf-first | a parity test per swapped atom (accessibility role, focus, disabled, light and dark); the export size delta is recorded | T1 | ui | Blocked (no `@vllnt/ui-native` canary since 17 September: `npm view @vllnt/ui-native versions`) |
| S4 | Build the product screens from the frozen design once, on shared components | Playwright at desktop and phone widths, 0 console errors, axe clean; screens whose operations are missing (budgets, spend, federation) wait for protocol, SDK and Node first | T2, D0.4 | ui | Blocked (held by owner decision of 14 November until the ui-native canary) |

## Next up

Lanes run in parallel; gates run one at a time. After M0, in this order:

1. **lead:** record D-FLEET, D-H1, D-N2, D-B5 and D-PR1 as each slice starts; settle D-114 on scope; DOC. Owner
   actions: Q4 (billing), Q5 (developer accounts), Q2 (macOS runner disk).
2. **runtime:** G2, H1a and H1b (they unblock M1, S6, S7, N4 and A7); B2; N1; ZU1a;
   N2, N3 and N5; IN1 (the inbox unblocks bots, Desktop and phone approvals).
3. **clients:** C1 (it unblocks B7; with B2, B1); D3 once B2 lands; H6.
4. **agents:** B5; H5 once H3 is on main; A6 once N4 is; S73a once B2 is.
5. **ui:** D0.4 frames for the next client slices. T2 and S4 wait for the ui-native canary.

## Decisions and owner questions

<!-- prettier-ignore -->
| ID | Question (new dependency or service, if any) | Blocks | Recommended |
|---|---|---|---|
| D-114 | Third-party extensions (pending since 22 October) | M8 | Record the owner's 10 November direction as the go on scope; in-process Node code stays rejected; open choices under M8 stay with the owner |
| D-FLEET | How many Nodes become one place | N5, IN1, D6 | Accept: client fan-out, one scoped credential per Node, no control Node in v1 |
| D-H1 | Executor registry and capability contract | all of M1 | Accept: registered ids, capability declaration, the two fallbacks |
| D-H4 | ACP support (new dependency: the ACP protocol and its official TypeScript SDK) | H4 | Accept, with a Maia-owned stub agent for CI and one named real agent for fixtures |
| D-N2 | Tailnet reach with Maia authentication | N2, PH3 | Accept: loopback bind kept, explicit per-Node tailnet setting, SSH stays, never public by default |
| D-B3 | Remote MCP endpoint and bot principals (new dependency: MCP Streamable HTTP) | B3, B4, B6 | Accept: Node API reach, per-principal tokens, roles decide tools, bots propose and people confirm |
| D-B5 | Inbound trigger ingress | B5 | Accept: loopback or tailnet callers only in v1 |
| D-PR1 | GitHub access for PR operations (uses the GitHub App Connection, D-121) | PR1, D9 | Accept: polling, no inbound webhook |
| D-DU | Desktop updater trust model (new dependency: the Tauri updater plugin) | DU | Signed artifacts, rebuilt bundles only, no remote web bundles, no staged rollout |
| D-PH2 | QR pairing on the phone (new dependency: an Expo camera or barcode module) | PH2 | Accept |
| D-PH5 | Push notifications with no content (new dependency: Expo push service and module) | PH5 | Accept id-only payloads; the push account is an owner action |
| D-A3 | Scoped secret grants | A3 | Design and security review first (secrets are an owner hold) |
| D-219, D-222 | Shared-state plane (a database service) and web client with phone notifications, both proposed | later only | Keep proposed; no milestone depends on them; D-PH5 supersedes D-222 in part |
| D-224 | Agent memory and confirmation rules (proposed) | S6 | Accept the interrupt-needs-confirmation rule S6 reuses; memory stays under Later |
| D-226 | `@vllnt/ui-native` atoms inside the Tamagui client | T2 | Accepted 9 November; the `apps/client/AGENTS.md` amendment lands with the first swap |
| Q1 | Canary publish route (npm trusted publishing needs hosted runners) | CP1 | Partly settled by #306: Linux jobs on the Linux pool; the macOS build, npm publish and `latest` stay hosted |
| Q2 | macOS runner disk | DU, PH4 | Free about 25 GB |
| Q4 | Hosted-runner billing (spend) | CP1, DU, PH4, macOS CI | The owner chose no new spend (14 November); the hosted jobs stay blocked until billing returns or a macOS runner exists |
| Q5 | Apple developer and Google Play accounts (spend, accounts) | PH4b, PH5 | Owner action; recommended: one organization account each |

The lead assigns D-numbers as slices start; the next free number is D-228.

## Later, gated

Each track starts only when its gate is met and then needs its own slices and checks.

- **Shared-state plane (D-219):** after a self-hosted spike passes its limits; unlocks the web
  client (D-222), teams, enterprise and federation.
- **Manager thread:** after M4 and M7. **Chat channels as clients, A2A peers:** after B3 and B4.
- **Relay for phones off the tailnet** (a hosted service, needs owner approval). **Over-the-air phone updates:** after ZU1e and
  an update-server decision. **Phone confirmations of Maia mutations:** after a trusted-confirmation
  design for phones.
- **Previews and devices:** after D5. **Customise Maia (layout diffs, revert):** after M5.
- **Agent memory (D-224):** after A2 and a person-approval flow.
- **Move from an unreachable Node:** after S1 and a fencing epoch per Session. **Automatic
  placement of new Sessions:** after N4 is in daily use.

## Not now

- Terminal-multiplexer parity; automatic reassignment of Sessions between Nodes (moves are
  explicit and confirmed).
- Extension code inside the Node process, and extension-defined operations, Connection kinds or
  client views (D-114). Executors stay a static registry (H1a).
- Public exposure of a Node, the MCP endpoint or trigger ingress by default.
- Windows runners, guest or share links, secrets typed on the phone, source hosts other than GitHub,
  user-registered MCP servers per Session.

## Release

Canary only (D-202, D-185). The owner confirms, moves or withdraws the dated targets at M0 exit:
readiness for external users in mid-December 2026, and open source in January 2027 on canary. CP1
gates both: no canary has reached npm since 5 November.
