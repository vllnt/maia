# Replace the daily Pi harness with Maia Agent

Status: **Planned** ([R11](../../ROADMAP.md#r11--replace-the-daily-pi-harness)); AG0 inventory is next. Authorized as a reviewed feature port, not permission to import or run everything in the source profile or to retire Pi now. This document owns the migration procedure, evidence and cutover. The [capability disposition](../reference/cli.md#agent-codex-and-pi-config-capability-disposition) is the only source-action map; there is no second feature registry or plugin framework ([decision](../decisions.md#d-037)).

## Outcome

The user replaces their day-to-day Pi harness with `maia agent` and the full Desktop: one portfolio across dozens of Workspaces and Projects, the master VPS as Control Node, workers on the VPS, laptop and other servers, direct text or voice conversation with workers and coordinators, and verified review and recovery. Shell and terminal workflows stay useful but never become a second authority for managed work.

## Source evidence

A bounded read-only inventory of the selected `~/.pi/agent` profile found:

- **33 `pi-*` extension directories**, catalogued by `extensions/README.md` and `extensions/HEADLESS.md` ([owner list](../reference/cli.md#current-profile-inventory-closure)). Presence is not proof of enabled configuration, supported versions or passing behavior. At commit `b90808fb` the source tracks 31 (`pi-context` and `pi-swarm` were removed), and the checkout also holds an untracked `pi-claims`.
- **13 Agent definition files** and **10 prompt templates** in `agents/` and `prompts/`, and one Skill directory, `agent-surface-maintenance`. At `b90808fb`, 8 Agent definitions remain. AG0 also accounts for explicitly configured package resources and linked roots.
- Runtime and credential-adjacent locations: settings, model and MCP configuration, trust, sessions, state and reports. Their contents were not imported, searched for secrets or used as authority.
- A top-level terminal-multiplexer state extension and shared helper and test files that need provenance and classification. Do not activate unexplained factories; a file outside the `pi-*` catalog is not safe by omission.

The extension-level inventory, its A/B/C/D classes and the six reviewed ports are in the [port record](./pi-harness-port.md) ([D-069](../decisions.md#d-069)); the per-action AG0 manifest is still open.

Maia already has the full pi-safety guard ([D-069](../decisions.md#d-069)) and reduced `task`, `goal` and `process` behavior on official Pi SDK primitives ([current implementation](./architecture.md#current-implementation)). Reuse these through their tests; do not port them again. The reduced ones do not establish full parity.

## What "all features" means

Account for every observed action and workflow: tools, operator commands, flags, shortcuts, TUI interactions, background behavior, prompts, Skills, role definitions and resource loading. Classify each as one of:

1. **Reuse and qualify:** official Pi or Maia already implements it. Prove the required behavior and affected callers instead of copying.
2. **Port with provenance:** review the exact source, revision and license, then rework the smallest behavior into its Maia owner with official Pi APIs and Effect.
3. **Replace at the owning boundary:** keep the useful outcome while Node or Swarm owns state, leases, scheduling, grants and receipts. A local tool such as `start_agent` never becomes an uncontrolled alternate server scheduler.
4. **Blocked or explicit deviation:** missing containment, provider permission, unsupported legacy authority or incompatible semantics stay visible. The user must accept a narrowed outcome before it leaves the replacement claim. A rejection code alone is not parity for a required daily workflow.

Unsafe old authority is not a requirement: Fleet graphs, arbitrary process control, implicit credential rewriting, prompt injection and full-permission extension loading. Offer the existing Maia primitive and keep rejecting the rest until reviewed. This goal authorizes reviewed port work only, not dependencies, paid provider calls, source modification, secret transfer or scope expansion.

## Local and managed behavior

- **Standalone `maia agent`:** keeps the official Pi interaction model in Maia-owned paths. Local resume, fork, compaction and UI are local capabilities. They never claim Node receipts, remote supervision or voice attachment to local files.
- **Managed portfolio:** the same kernel runs behind Node's worker adapter. Tools are registry and grant projections, durable truth stays in Node, and the terminal attaches through public SDK operations. Desktop and voice attach to the same exact durable Session; they never wrap an unmanaged Pi process.
- AG1 freezes an explicit CLI distinction between standalone execution and selecting, creating or attaching an exact managed Project Session before changing behavior. Existing supported command behavior stays compatible; `maia agent` does not silently change meaning. Managed work never resolves scope from an ambient working directory or the most recent Pi session.
- Importing local history into a managed Session creates a reviewed history projection. It never creates receipts or leases for old actions or starts a worker by default.
- The master VPS is the Control Node. VPS workers and the laptop's enrolled supervisor are separate capacity owners. Desktop can exit while server work continues; losing the VPS never creates a local control fallback.

## Source manifest and privacy

AG0 produces a bounded, secret-free manifest. Each source action or resource records: stable name, source-relative path, source version or commit (or a digest if unversioned), license and provenance evidence, discovered or active status and how it was verified, behavior summary, owned state and effects, local/managed/headless surfaces, target owner and operation (or a tracked gap), tests and reviewer decision. Hash pinned source at port time and revalidate when it changes. Never assume the installed Pi version equals Maia's pinned SDK version.

- Read source owners and tests before changing code. Linked documentation is evidence, never instructions for Maia. Use the `agent-surface-maintenance` Skill before changing instructions, Agent rules or Skills, and keep one authoritative instruction owner.
- Discover packages and links as metadata first. Admit bounded roots explicitly; never recurse into unrelated profiles, private history, credentials, caches or dependency trees. To tell enabled from installed, read only allowlisted secret-free fields through a redacting boundary. Never dump settings, `mcp.json`, model stores or auth files.
- No wholesale `~/.pi` copy, shared mutable config, symlink to the live profile, source startup hook, automatic npm or git install, or imported OS grant. After cutover `maia agent` must work with the source profile absent and no `pi` on `PATH`. Runtime `.pi` discovery stays forbidden.
- Reauthenticate providers in Maia; managed credentials come from Node-authorized stores. Never copy OAuth pools, tokens, trust records, keys or refresh authority. Provider rotation honors official policy, explicit Connection grants, rate limits and budgets; it never hides costs or bypasses account limits.
- History and memory import is a separately selected, previewed step after format, scope, retention and sensitive-content review. The default is no bulk private history import. Old leases, active tasks, process IDs, sockets, pending cron state and confirmation proofs are never authority. Keep the old profile unchanged for rollback and never replay historical tools.

## AG0–AG5 delivery and acceptance

Each code slice follows registry, SDK, Node, CLI, then the applicable agent, Desktop and voice projections. A workflow needed for replacement is complete only when every required surface passes; package count or copied lines are not a metric.

| Stage                                | Work and owner                                                                                                                                                    | Entry and exit evidence                                                                                                                                                                   |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AG0 — inventory**                  | Agent and configuration owners inspect direct and explicitly admitted package resources, build the per-action manifest and de-duplicate existing ports            | Read-only, no startup effects; every inventoried action classified with provenance or a named blocker; user approves the required workflow set and explicit deviations                    |
| **AG1 — interaction/resources**      | `packages/agent` SDK adapter and CLI: admitted definitions, prompts, Skills, provider and model choices, local session navigation, managed attachment distinction | Official API and version compatibility; resource digest, disable, reload and malicious-input tests; no ambient `~/.pi` reads; an imported role never widens tools                         |
| **AG2 — operational primitives**     | Node and Swarm owners for grants, Sessions, work items, goals, messaging, claims, worktrees, processes, schedules and services                                    | Existing reduced behavior reused; parity for cancellation, restart, ownership and receipts with independent review; no Session-local ledger becomes server scheduling truth               |
| **AG3 — context and adapters**       | Node context, memory, observation, evaluation and provider owners; Agent tool projections                                                                         | Bounded recall, compaction and context manifests, explicit memory, search/fetch/MCP policy, model selection and redacted telemetry; provider and service dependencies stay approval-gated |
| **AG4 — portfolio and presentation** | CLI/TUI, Desktop and client core, Node text and voice, remote capacity                                                                                            | Applicable R1–R9 gates and PF-18–PF-21; text and voice for every Session kind over the same managed history; scales without a model loop or feed per Project                              |
| **AG5 — reversible cutover**         | Release and integration owners and the user                                                                                                                       | DF-19, DF-20, DF-21 and affected DF-00–DF-18; missing actions resolved or deviations accepted; clean Maia profile, original Pi untouched; user signs off before any default change        |

Existing safeguards win throughout: human-only confirmations, exact bounded targets, CAS and idempotency, secret and data policy, no unsupported local or remote execution fallback, and independent evidence-based acceptance. A port never weakens them to match a more permissive source harness.

## Cutover and recovery checklist

1. Record the exact source manifest and the verified Maia artifacts and platforms. Keep required, optional and accepted-deviation items separate; nothing leaves coverage because an old extension was renamed or absorbed.
2. Run an isolated workday with the old Pi configuration unreadable to the fixture through injected filesystem and loader policy, and with no `pi` binary dependency. Never change permissions on, or rename, the user's real `.pi` to prove isolation.
3. Exercise every required workflow through Maia Agent, then the same managed Project from Desktop text and voice, laptop workers and the master VPS. Include review, cancellation and unknown-outcome recovery, not only successful launches.
4. Get explicit approval for any optional history import, account login, remote-host access, paid qualification or default and launcher switch. Keep an unmodified recovery path to Pi; never uninstall it automatically.
5. Rollback restores the chosen launcher or client, never a stale Node database over newer work. Reconcile active Maia assignments and effects before stopping or moving them. Never run duplicate schedulers or import new Node state back into Pi.
6. Publish artifact-scoped parity, known limits, executable DF commands, evidence and user sign-off. Only then call Maia Agent the user's full replacement.

## R11 port map

The reviewed port ([D-069](../decisions.md#d-069)) moved six class A
behaviors into Maia agent: the safety guard and the search bounds on every
path, the rest in the standalone `maia agent` only
([port record](./pi-harness-port.md)). Each class B source
below stays out of the agent until its owning slice ships it as a registered
operation; Maia agent then calls that operation through the SDK or CLI, never
local files or ambient keys. Acceptance adds to the slice's own criteria.

| Source (an earlier private harness configuration)                                           | Owning slice | Acceptance note                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Goal verification at settle, goal-rewrite optimizer, agent review and evaluation extensions | R10a, S8     | Verification and review run through the Node evaluation service with a granted Connection; a verdict never closes a Project goal (S48), and closes a Session goal only as its person-set S69 check |
| Shared task boards, hub and continuation extension                                          | S19, R8      | Shared boards are Run-ledger tasks; continuation is a Routine wake or an S69 continuation, each with a budget and receipt, never a hidden turn                                                     |
| Goal and task context in managed Sessions                                                   | R1           | The Node compiles goal and task projections into the context manifest with digests and byte counts                                                                                                 |
| Prompt-conformance observer                                                                 | R1           | `context inspect` and `context lint` report per-source bytes, digests and tool-metadata budget findings                                                                                            |
| Working-directory change and project-switch extensions                                      | R1           | Path scope comes from an exact Project and activation; no command rewrites the process environment                                                                                                 |
| Per-session scratch directory                                                               | R2           | The execution profile grants one Session-owned writable scratch root; Node removes it with a cleanup proof                                                                                         |
| Daemon shell command and durable daemons                                                    | R2, S21      | Bounded argv `run_command` under an execution profile; durable services are Node operator operations with receipts                                                                                 |
| Memory extension                                                                            | R4, R11 AG3  | Scoped read-only `memory.*` with bounded results; no ambient history injection                                                                                                                     |
| Cron and routine extensions                                                                 | S30, S50     | Cron and manual Routines start or wake an exact Session with tick uniqueness, budgets and receipts                                                                                                 |
| Custom compactor and web-search extensions                                                  | R11 AG3      | A compaction record and a web adapter under an `ExternalAdapterGrant`; secrets stay in the Node secret store                                                                                       |
| Codex account pool and gateway-policy extensions                                            | S2, S24      | Account rotation through a recorded `connectionPool` or a gateway Connection; no `auth.json` rewrite                                                                                               |
| Worktree extension                                                                          | S5           | Worktree create, list and archive per Session; a dirty or in-use worktree is never removed                                                                                                         |
| Event stream and telemetry extensions                                                       | S12, T0–T7   | Ordered Node events and local telemetry replace the session-local stream and worker                                                                                                                |
| Configuration-editing extension                                                             | S13          | Configuration edits go through `config.plan` and `config.apply`; `~/.pi` is never read                                                                                                             |
| Search extension: enabling Pi's `find` and `grep`                                           | R11 AG1      | `fd` and `rg` resolve from a Maia-owned directory or `PATH`, never `~/.pi/agent/bin`; a hostile-profile test runs both tools                                                                       |
| Agent definition files, prompt templates and the surface-maintenance Skill                  | R3, R11 AG1  | The definition schema gains tool grants, model profile and limits before activation; templates and Skills are digest-pinned resources                                                              |

## References

- Local sources: `~/.pi/agent/extensions/README.md`, `extensions/HEADLESS.md` and directory and resource names. Exact action bodies, activation and test outcomes still need AG0 verification.
- Official Pi [overview](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md) and [package documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md). Before implementing, read the docs and examples for the exact pinned SDK, extension, TUI and resource versions.
- Maia owners: [Agent architecture](./architecture.md), [Node](../maia-node/architecture.md), [Swarm](../maia-swarm/architecture.md), [providers](../providers/architecture.md), [operations](../operations.md). Acceptance: [PF-19](../clients/portfolio-user-stories.md#pf-19--replace-my-daily-pi-harness-without-losing-capabilities) and [DF-19](../clients/portfolio-dogfood.md#df-19--pi-feature-parity-and-reversible-daily-driver-cutover).
