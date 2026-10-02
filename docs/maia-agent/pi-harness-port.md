# Pi harness port record

Status: **Source candidate** for the six ported items; the rest is mapped, not
built. This record is the extension-level inventory of the owner's Pi harness
and the result of the authorized port ([D-069](../decisions.md#d-069)). The
[migration plan](./pi-harness-migration.md) still owns the per-action AG0
manifest and the cutover; the
[capability disposition](../reference/cli.md#agent-codex-and-pi-config-capability-disposition)
stays the target map per source action.

**Source.** `git@github.com:vllnt/pi-config.git`, the `~/.pi/agent` checkout,
commit `b90808fbd2e51301ab8351367c69c5166c44ead7` ("chore: remove pi-context
and pi-swarm extensions"). Only files that commit tracks were read, as data.
Credentials, sessions, runtime state and the uncommitted working-tree changes
were not read, and Pi was not run. `pi-claims` is untracked at that commit and
was classified by name only.

**Classes.** **A**: ported into `packages/agent` (in-session, no durable
authority). **B**: re-homed on Maia Node or the CLI; the owning slice is in
the [R11 port map](../../ROADMAP.md#r11-port-map). **C**: excluded
agent-to-agent and RPC plumbing, which Maia Node and the CLI own. **D**: not
useful, or superseded by Pi 1.0 or Maia.

## Extensions (32)

A: 6, B: 17, C: 5, D: 4. Paths are under `extensions/`.

| Source                   | What it does                                                         | Class | Maia owner and why                                                                                                                                     |
| ------------------------ | -------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pi-safety/`             | Blocks recursive `rm` and `find -delete` of `/`, `/root` and home    | A     | Full parser ported over Maia's reduced guard, which missed 28 of the 55 blocking source cases and blocked 4 harmless ones                              |
| `pi-search/`             | Bounded `find` and `grep` (80 by default, 200 at most)               | A     | Bounds ported as a `tool_call` handler on Pi's own tools; the standalone agent enables both. No network                                                |
| `pi-goal/`               | `/goal`, the `goal` tool, a goal prompt frame, Luna verify-at-settle | A     | `/goal` and the frame ported on Maia's existing `goal` tool. The rewrite optimizer and verify-at-settle call a second paid model: B (R10a)             |
| `pi-tasks/`              | Session task ledger, `/tasks`, hub, Factory boards, continuation     | A     | `/tasks` view and the hot-set digest ported on Maia's existing `task` ledger. Shared boards, continuation turns and the inbox: B (S19, R8) and C (S17) |
| `pi-session-title/`      | Paid-model session titles, heuristic fallback                        | A     | Heuristic naming of an unnamed standalone session ported. Model titles need extra provider credentials: D                                              |
| `pi-prompt-conformance/` | Prompt and provider-request observer, metadata budgets               | A     | Tool-metadata budgets ported as a kernel contract test. The observer and `/prompt-conformance` are R1 `context inspect`/`lint`: B                      |
| `pi-agent-review/`       | Automatic Jev review through the Vercel AI Gateway                   | B     | R10a evaluation service; sends conversation text to a paid gateway with an ambient key                                                                 |
| `pi-cd/`                 | `/cd` that forks the session and rewrites `PWD`                      | B     | R1 `project.*` and explicit path scope; mutates the process environment                                                                                |
| `pi-codex-pool/`         | Codex login pool that rewrites `auth.json` and polls usage           | B     | S2 `connectionPool` and S24 gateway Connections; owns credentials and network                                                                          |
| `pi-config/`             | `config.toml` overlay and `/config`                                  | B     | S13 configurator; reads `~/.pi` and project files                                                                                                      |
| `pi-crons/`              | Session-local `cron` tool and `/loop`                                | B     | R8 Routines; a timer that wakes the model spends budget without Node receipts                                                                          |
| `pi-custom-compactor/`   | Routes compaction to cheaper summarizer models                       | B     | R11 AG3 compaction record with a Node-granted Connection. Pi 1.0 core already writes the same structured summary                                       |
| `pi-daemon/`             | systemd daemons, session processes, `shell`                          | B     | Durable services: S21 and Node operator operations; `shell`: R2. Session `process` was already ported                                                  |
| `pi-eval/`               | Jev classification of text and project files                         | B     | R10a and S8 evaluation; paid gateway with an ambient key                                                                                               |
| `pi-events/`             | Durable session event stream and idle wake                           | B     | S12 live Session item stream and `observe.events`                                                                                                      |
| `pi-exa/`                | Exa web search, fetch and research                                   | B     | R11 AG3 web adapter under an `ExternalAdapterGrant`; reads an ambient Exa key                                                                          |
| `pi-memory/`             | User and project memory, JSONL recall, harvest, retention            | B     | R4 learning records and the AG3 read-only memory adapter; reads all session history                                                                    |
| `pi-projects/`           | Project discovery from sessions, history-read grants                 | B     | R1 portfolio reads and `project.*`                                                                                                                     |
| `pi-routines/`           | Durable Factory routines on a `pi-rpc` host                          | B     | R8 Routines; Factory and Fleet stay rejected                                                                                                           |
| `pi-session-scratch/`    | Per-session disposable directory and its cleanup                     | B     | R2 writable roots in the execution profile; deletion and reconciliation need a lifecycle owner                                                         |
| `pi-telemetry/`          | Metadata telemetry worker                                            | B     | T0–T7 local telemetry                                                                                                                                  |
| `pi-vercel-policy/`      | Vercel Gateway model catalog, ZDR policy, loopback proxy             | B     | S24 gateway Connections; network and credential handling                                                                                               |
| `pi-worktree/`           | Create, list and remove Git worktrees                                | B     | S5 worktree per Session                                                                                                                                |
| `pi-a2a/`                | Session-link and A2A receipt library                                 | C     | Agent-to-agent: Node A2A v1 and S17                                                                                                                    |
| `pi-agents/`             | `agent` tool: SDK and RPC children, discovery, messaging             | C     | Agent-to-agent: Node and Swarm Sessions (`session.spawn`, S17, S18b)                                                                                   |
| `pi-claims/`             | Claims between agents (untracked; not read)                          | C     | Agent-to-agent coordination: S16 leases                                                                                                                |
| `pi-interactions/`       | Private inbox and active-session directory                           | C     | Agent-to-agent messaging: S17 and the Session inbox                                                                                                    |
| `pi-rpc/`                | Durable `pi --mode rpc` host and heartbeat                           | C     | RPC plumbing: Node `harness/pi-rpc` and the managed worker                                                                                             |
| `pi-model-policy/`       | Restores a default model in `settings.json` after `/model`           | D     | Superseded: Maia keeps settings in memory and reads `[agent] model` from `config.toml`                                                                 |
| `pi-prompt/`             | Luna router for prompts sent mid-run, `/queue`, `/enhance-prompt`    | D     | Needs a second paid model; Pi's own steer and follow-up keys cover the routing                                                                         |
| `pi-session-chrome/`     | Editor-border status, run stats, `/rename`                           | D     | Superseded by Pi 1.0's footer, `/session` and `/name`                                                                                                  |
| `pi-terminal-ui/`        | Widget host and `/dashboard`                                         | D     | Superseded by Pi 1.0 `InteractiveMode` and the S12 `PiTuiRenderer`                                                                                     |

## Other assets

| Source                                                                                                            | Class | Maia owner and why                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents/*.md` (8: Explore, Plan, debugger, deep and fast code reviewers, two security reviewers, general-purpose) | B     | R3 and R11 AG1. `maia.agent-definition/v1` has no tool grants, model profile, thinking level or turn limit, and Node refuses to activate bound definitions, so shipping them in `services/node/src/agent/shipped-definitions.ts` would run nothing |
| `prompts/*.md` (10 templates)                                                                                     | B     | R11 AG1 admitted prompt templates; Maia loads no prompt templates today                                                                                                                                                                            |
| `skills/agent-surface-maintenance/`                                                                               | B     | R11 AG1. A Project can already admit it through `agent.resources.skills` in `.maia/maia.json`; it is no Maia built-in                                                                                                                              |
| `extensions/README.md`, `HEADLESS.md`, `structure.test.mjs`, `tool-surface.test.mjs`, `headless.test.mjs`         | D     | The source repository's own rules and gates; Maia has its source-organization, Effect and D-067 list checks                                                                                                                                        |
| `extensions/tool1-agent-state.ts`                                                                                 | D     | Third-party tool1 integration that reads ambient environment variables and a socket                                                                                                                                                                |
| `extensions/pi-package-path.mjs`, `.d.mts`                                                                        | D     | Locates the installed Pi package; Maia bundles Pi                                                                                                                                                                                                  |
| `AGENTS.md`, `README.md`, `settings.json`, `config.toml`, `package.json`, `pnpm-*`                                | D     | Personal operating rules and harness configuration, read for structure only                                                                                                                                                                        |
| `.pi/extensions/sync.ts`, `.pi/config.toml`                                                                       | D     | Git sync of the source repository                                                                                                                                                                                                                  |
| `factories/**`                                                                                                    | D     | Factory and Fleet definitions; Maia rejects those runtimes and re-authors routines under R8                                                                                                                                                        |
| `docs/**`, `scripts/**`                                                                                           | D     | Evidence and plans of the source harness                                                                                                                                                                                                           |

## Ported files

Each file names its source path and commit in a header comment.

| Maia file (`packages/agent/src/`)                                                  | Source (`extensions/`)                                 | Tests                                                                |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------- |
| `extensions/safety/shell-tokens.ts`, `command-wrappers.ts`, `destructive-guard.ts` | `pi-safety/destructive-guard.ts`                       | `destructive-guard.test.ts` (source cases), `runtime/kernel.test.ts` |
| `extensions/search/bounds.ts`, `extension.ts`                                      | `pi-search/bounds.ts`, `index.ts`                      | `bounds.test.ts`, `runtime/kernel.test.ts`                           |
| `extensions/goal/section.ts`, `command.ts`, `context.ts`                           | `pi-goal/prompt-frame.ts`, `actions.ts`, `commands.ts` | `section.test.ts`, `command.test.ts`, `runtime/kernel.test.ts`       |
| `extensions/tasks/summary.ts`, `context.ts`                                        | `pi-tasks/task-text.ts`, `runtime.ts`, `commands.ts`   | `summary.test.ts`, `runtime/kernel.test.ts`                          |
| `extensions/prompt-section/prompt-section.ts`                                      | `pi-tasks/task-text.ts`, `pi-goal/prompt-frame.ts`     | `prompt-section.test.ts`                                             |
| `extensions/title/title.ts`, `extension.ts`                                        | `pi-session-title/title.ts`, `lifecycle.ts`            | `title.test.ts`, `runtime/kernel.test.ts`                            |
| `runtime/kernel.test.ts` (tool-metadata rules)                                     | `pi-prompt-conformance/conformance.ts`                 | itself, with a negative control                                      |

The managed worker loads the safety guard and the search bounds only. The
`/goal` and `/tasks` commands, the `maia_goal` and `maia_tasks` prompt
sections, session naming and the active `find` and `grep` belong to the
standalone `maia agent`; in managed Sessions the Node owns commands, context
and Session metadata.
