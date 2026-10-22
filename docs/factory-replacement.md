# Replacing the owner's factory

Status: planned (FR0–FR6, owner direction 22 October 2026). The
[roadmap](../ROADMAP.md#replace-the-owners-factory--fr0fr6) owns order and
entry conditions.

The owner runs two agent factories on another platform. One is active and
one is paused. Each has its own servers and worker hosts. This plan replaces
both, including their servers and workers, with Maia:

- CLI and SDK first, then Desktop.
- Rollback stays possible until the last phase.
- The plan is also Maia's main dogfood: every gap it finds becomes a slice.

## Baseline to beat

Source: the owner's operator snapshots from 10 to 20 October 2026. Runtime
latencies, run durations and database size come from one read-only pass on
the production host during the shadow run (FR3).

- **Scale.**
  - 40 agents on Claude Code and Codex harnesses, through a provider gateway.
  - 30 cron routines, about 134 ticks a day.
  - Two GitHub repositories.
  - One control-plane VM (2 vCPU) and one worker VM (4 vCPU) configured for
    99 concurrent runs.
- **Output.**
  - About 1,100 runs a day.
  - 27–29 merges a day against a target of 48.
  - 37–41 runs per merge against a target of 20.
- **Losses.**
  - 29–33% of runs fail.
  - About 40% of a day's runs were lost to restarts and deploys.
  - 290 quota errors in a week.
  - The control plane saturated its CPU while its callback and credential
    paths timed out.
- **Causes.**
  - Deploys kill running work.
  - One undersized control plane.
  - A shared quota with no governor.
  - Every tick opens a new task and session that loads about 23 Skills.
  - Chained review passes per pull request.
  - Routines aimed at paused agents.

## Cutover gates

The new system must meet these, measured with T1–T3, S56, S15 and S59, at
equal or lower token spend:

- No run is lost to a Node update or restart (RL6, S70, S27).
- Wake-to-start p95 is at most 2 s on an idle Execution Node.
- A tick with nothing to do starts no Session (S60, S65).
- Failed runs stay under 10%, each with a typed cause.
- No run starts for an Agent that cannot run (S65).
- At most 20 runs per merge and at least 48 merges a day.
- No quota stop: the S65 governor keeps each Connection under its window.
- The Control Node process uses under one vCPU at baseline load, workers
  excluded.

S74 computes each gate from T1–T3, S56's run spans and S61a's merge feed,
and is tested on recorded fixture days with known counts:

- A run is every durable execution attempt: each dispatch of a Routine
  step or task to an executor, retries and turns in a reused Session
  included.
- A merge is a pull request a Maia task opened that merges into a bound
  repository's default branch, counted on its merge day.
- Runs per merge is the runs started in a window over the merges in it,
  the same ratio as the baseline; failed runs and work that never merges
  still count.
- The failure rate is runs settled failed or lost over all runs, by typed
  cause.
- Token spend compares tokens per merge from T2 with the old factory's
  usage for the same days, from its records or the provider gateway's
  logs, read in the FR3 pass.

## Mapping

| Current factory                                       | Maia                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Company                                               | Workspace on one Control Node (one Node per company is the alternative)                    |
| Agent with harness, model, effort, Skills and manager | Agent (S49) with a manager reference                                                       |
| Cron routine, skip if running, skip unchanged         | Routine (S30, S50), no overlap, S60 skip unchanged                                         |
| Task tree, blocked parent, wake on last child         | Tasks (S53)                                                                                |
| Comment and assignment wakes                          | Task messages (S17, S53) with S60 coalescing                                               |
| Skills store and protected text                       | Skills (S22) loaded progressively; changes by preview and confirmation                     |
| Approvals, goals, inbox                               | Previews and confirmations, goals (S48, S54), attention inbox (R8)                         |
| GitHub plugin and its App                             | GitHub (S61a, then S61b), reusing each company's existing GitHub App                       |
| Provider gateway                                      | Gateway Connections (S24), required for every harness (S57a)                               |
| SSH worker hosts                                      | Execution Nodes (S10, S14, S58)                                                            |
| KPI, retro and governor scripts                       | Telemetry (T1–T3), tracing (S56), alerts (S74), evals (S62), governor (S65), budgets (S55) |
| Hot backups, snapshot and apply tooling               | Backups (S63), configuration as code and templates (E5, S63)                               |

Gate scripts do not move into the Node. A step's agent runs its script
inside its sandbox, and S60 skips unchanged ticks.

## What the replacement adds

- **Import (S75).** `maia import <export>` reads the current factory's
  export through its API, read-only. It previews every Agent, Routine,
  Skill, goal, Project and repository binding, and a person confirms.
  - Routines arrive disabled.
  - Secrets and run history are never imported: the person reconnects
    credentials, and history stays in the archive.
  - Re-running the import is idempotent by source ID.
- **Reporting lines (S49).** An optional manager Agent, used for escalation
  and review routing.
- **GitHub writes as configuration (S61, D-116).** Opening pull requests,
  reviews and merging are Workspace configuration, like Skills, Agents and
  tool access. A person grants each write tool to exact Agents for exact
  repositories, and the repository's branch protection enforces checks and
  reviews. An ungranted write asks a person. Maia has no auto-merge logic of
  its own.
- **Alerts (S74).** Workspace thresholds on queue wait, wake-to-start,
  failure rate by cause, lost runs, quota errors and runs or cost per merge.
  Each breach raises one attention item (R8), plus a notification once S72
  ships.
- **Rebuild as code.** `maia template export` (S63) writes a Workspace as a
  versioned template. `maia template apply` rebuilds it on any Node, and the
  personal agent (S67) can preview either.
- **Optimize over time.** A weekly optimizer Routine reads the metrics and
  evals and proposes changes as previews: caps, Skills, models, schedules.
  A person confirms each one.

## Phases

- **FR0 now.**
  - Write the import mapping.
  - Write the Workspace configuration to carry over: Agents, Skills, tool
    access and merge grants.
- **FR1, the CLI and SDK factory path, on OpenShell (D-116).** The
  critical path:
  - S47a and S47b
  - S2, S26–S30, S27, S49 with managers, S50, S53, S60a, S65, S55
  - S61a, S24 and S57a
  - S15, S59, S56's run spans, T1–T3, R8a and S74
    - S63, S70, S75, S7 for Session caps above 8

    - RL3, RL4 and RL6, and E2a before FR2

  - S42's worktree show and handoff

- **FR2, servers.**
  - Install from npm by exact version: `@maiaos/cli`, then
    `maia node install` (S14, S58). The canary channel is used until RL0–RL4
    make stable the default.
    - Run the Control Node on a new host beside the current factory, sharing
      no database or credentials. Its workers run on that host at first, sized
      for the load; remote Execution Nodes join once S58 and MN2–MN3 qualify.
- **FR3, import and shadow, after FR1 and FR2**
  ([self-hosting](./self-hosting.md)). Import the active factory and run its
  Routines for three days in a shadow Workspace that cannot write to GitHub.
  - Its only GitHub credential is a separate GitHub App with read-only
    permissions, so no token it mints can push, comment, review or merge.
    It grants no write tool and holds no person's or old factory's token.
  - S47 providers inject that token outside the sandbox, so a shell
    `git push` or a direct API call from the sandbox has no write
    credential either.
  - Outputs stay in Maia as task artifacts, never as GitHub drafts. The
    metrics are then compared with the baseline.
  - One read-only pass on the old production host, approved for dogfooding,
    measures the latencies, run durations, database size and token usage
    the snapshots lack.
- **FR4, cutover routine by routine**, once SH2 holds and S75's open-task
  round trip passes on the imported factory.

  - Forward: pause the old routine and let its running runs end, re-run
    the import for its open tasks by source ID, then enable Maia's Routine
    with its write grants.
  - Rollback: hold Maia's Routine (S70) so nothing new dispatches, and let
    running runs end or cancel them; settle each `outcome-unknown` write by
    a GitHub read and reconcile receipts; export each open task by exact ID
    with its issue or pull request for the old routine to take over; then
    the person resumes the old routine. Maia's side is one preview and
    confirmation.
  - The old system stays installed and paused, with its data and
    credentials, until 14 days after the last routine moves.
  - The paused factory is imported without a shadow run.

- **FR5, decommission.**
  - Archive the old database encrypted and offline.
  - Stop its services.
  - Rotate every GitHub App key and provider key it held.
    - Re-enroll its hosts as Execution Nodes once MN2–MN3 qualify.
- **FR6, Desktop.** DP2 pages for tasks, attention, Agents, Routines and the
  fleet, each after its CLI path.

## Working locally in parallel

- **On Maia itself.** `pnpm dev:worktree create <name>` gives each person or
  agent an isolated checkout with its own branch, profile, `MAIA_HOME`,
  Node, ports and a shared build cache ([development](./development.md#parallel-worktrees)).
  FR1 qualifies eight at once with no collision, and one command opens a
  worktree's Desktop against its own Node.
- **On any Project.** Each Session works in its own worktree (S5), with
  leased ports (S16), worktree show, handoff and preview tools (S42) and
  review (R5). `createSessions` (S44) starts many at once.

## Acceptance

- The import preview lists every source item, and confirming creates exactly
  those. A second run creates nothing new.
- During the shadow run, injected push, API write and merge attempts from a
  tool, a sandbox shell and a service are each refused, and the
  repositories' audit logs show no write from the shadow's App.
- Each cutover gate holds for seven consecutive days of production load.
- A Node update during peak load loses no run.
- Rolling back one routine, including after a lost acknowledgement and with
  tasks created since cutover, takes one confirmation in Maia, loses no task
  and repeats no write.
- After FR5, no credential the old factory held still works.
