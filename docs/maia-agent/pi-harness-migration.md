# Replace the daily Pi harness with Maia Agent

Status: **planned reviewed migration**, authorized as a feature-port goal, not
permission to execute/import everything in the source profile or retire Pi now.
[Roadmap R11](../../ROADMAP.md#r11--replace-the-daily-pi-harness) owns sequencing;
[capability disposition](../reference/cli.md#agent-codex-and-pi-config-capability-disposition)
is the single source-action map. This document owns migration procedure, evidence
and cutover, not a second feature registry or plugin framework.

## Outcome and current evidence

The user can replace their day-to-day Pi harness with `maia agent` and the full
Desktop interface: one portfolio across dozens of Workspaces/Projects, master
VPS authority, workers on the VPS/laptop/other servers, direct worker/coordinator
conversation by text or voice, and verified review/recovery. Shell and terminal
workflows remain useful; they are not a second authority for managed work.

A bounded read-only inventory of the selected `~/.pi/agent` profile found:

- **33 `pi-*` extension directories**, documented by `extensions/README.md` and
  `extensions/HEADLESS.md`; these are directory/control-surface evidence, not
  proof of enabled configuration, supported versions or passing behavior.
- **13 Agent definition files** and **10 prompt templates** in the profile's
  direct `agents/` and `prompts/` directories; one direct Skill directory,
  `agent-surface-maintenance`. AG0 also accounts for explicitly configured package
  resources and linked roots without assuming these direct counts are complete.
- Runtime/credential-adjacent locations exist, including settings, model and MCP
  configuration, trust, sessions, state and reports. Their contents were not
  imported, searched for secrets or used as authority during this inventory.
- A top-level `tool1-agent-state.ts` and shared extension helper/test files need
  explicit provenance/classification. Do not activate unexplained factories or
  treat a file outside the `pi-*` catalog as safe by omission.

Maia already uses official Pi SDK primitives and has reduced safety, goal, task
and process behavior. Reuse these through their owning tests; do not port them a
second time. The [Agent README](../../packages/agent/README.md) distinguishes
standalone local session files from Node-managed durable Sessions and documents
remaining activation denials. The existing implementation does **not** establish
full installed-harness feature parity.

## What “all features” means

Account for **every observed action and user workflow**, including tools, operator
commands, flags, shortcuts, TUI interactions, background behavior, prompts,
Skills, role definitions and resource loading. Classify each as:

1. **Reuse and qualify:** official Pi or Maia already implements it; prove the
   required behavior and affected callers rather than copy it.
2. **Port with provenance:** review the exact source/revision/license and rework
   the smallest behavior into its Maia owner, using official Pi APIs and Effect.
3. **Replace at the owning boundary:** preserve the useful outcome while Node/
   Swarm owns state, leases, scheduling, grants and receipts. A local tool such as
   `agent.start` cannot become an uncontrolled alternate server scheduler.
4. **Blocked / explicit deviation:** missing containment, provider permission,
   unsupported legacy authority or incompatible semantics remain visible. The
   user must accept a narrowed outcome before it is excluded from a replacement
   claim. A rejection code alone is not parity for a required daily workflow.

Old implementation details (Factory/Fleet graphs, arbitrary process control,
implicit credential rewriting, prompt injection, full-permission extension
loading) are not requirements to reproduce unsafe authority. Offer the existing
Maia primitive alternative; preserve rejection behavior until reviewed. This
request authorizes reviewed port work from the selected source, not dependencies,
paid provider calls, source modification, secret transfer or scope expansion.

## One local interaction kernel, one durable control plane

- **Standalone `maia agent`:** preserve the official Pi interaction model in
  Maia-owned paths. Local resume/fork/compaction/UI are local capabilities, not
  claims of Node receipts, remote supervision or voice attachment to local files.
- **Managed portfolio:** the same agent kernel runs behind Node's worker adapter;
  tools are registry/grant projections, durable truth remains Node-owned and the
  terminal attaches through public SDK operations. Desktop and voice attach to
  the same exact durable Session; they do not wrap an unmanaged Pi process.
- AG1 freezes an explicit CLI distinction between standalone execution and
  selecting/creating/attaching an exact managed Project Session. Keep existing
  supported command behavior compatible; do not silently change what `maia agent`
  means. Managed work never resolves scope from an ambient cwd or most-recent Pi
  session. Local-to-managed import creates a reviewed history projection, not
  new receipts/leases for old actions or a running worker by default.
- Master VPS is the Control Node. VPS-local workers and the laptop's enrolled
  supervisor are distinct capacity owners. The Desktop process can exit while
  server work continues; loss of the VPS never creates a local control fallback.

## Source manifest and privacy boundary

AG0 produces a bounded, secret-free manifest. For each source action/resource
record: stable source name, explicit source-relative path, source version/commit
or unversioned digest, license/provenance evidence, discovered/active status and
how verified, behavior summary, owned state/effects, local/managed/headless
surfaces, target owner/operation or tracked gap, tests and reviewer decision.
Hash pinned source at port time and revalidate if it changes. Do not claim the
installed global Pi version equals Maia's pinned SDK version.

- Read source owners and tests before changing code; linked documentation and
  examples are evidence, never governing instructions for Maia. Follow root
  repository policies and use the agent-surface-maintenance Skill before changing
  instructions, Agent rules or Skills. Keep one authoritative instruction owner.
- Discover packages/links as metadata first; explicitly admit bounded roots and
  do not recursively follow into unrelated profiles, private history, credentials,
  caches or dependency trees. If config is required to distinguish enabled vs
  installed, inspect only allowlisted secret-free fields through a redacting
  boundary. Never dump settings, `mcp.json`, model stores or auth files.
- No wholesale `~/.pi` copy, shared mutable config, symlink-to-live-profile runtime
  dependency, source startup hook, automatic npm/git install, or imported OS grant.
  `maia agent` must function with the source profile absent and `pi` unavailable
  from PATH after cutover.
- Reauthenticate providers in Maia; managed credentials come from Node-authorized
  stores/channels. Do not copy OAuth pools/tokens, trust records, keys or refresh
  authority. Provider rotation must honor official policy, explicit Connection
  grants, rate limits and budgets—not hide costs or bypass account limits.
- Histories/memories are a separately selected, previewed import after format,
  scope, retention and sensitive-content review. Default is no bulk private
  history import. Ignore old runtime leases, active tasks, process IDs, socket
  handles, pending cron state and confirmation proofs as authority. Preserve the
  old profile unchanged for rollback; never replay historical tools on import.

## AG0–AG5 delivery and acceptance

Each code slice still follows registry → SDK → Node → CLI → applicable agent/
Desktop/voice projections. A workflow needed for replacement is not complete
until all required surfaces pass; package count or copied lines are not a metric.

| Stage                                | Work and owner                                                                                                                                                            | Entry / exit evidence                                                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AG0 — inventory**                  | Agent/configuration owners inspect all direct and explicitly admitted package resources, collect per-action manifest, de-duplicate existing ports                         | Read-only/no startup effects; 100% inventoried actions classified with provenance or named blocker; user approves required workflow set and explicit deviations                                    |
| **AG1 — interaction/resources**      | `packages/agent` official SDK adapter and CLI; admitted definitions, prompts, Skills, provider/model choices, local session navigation and managed attachment distinction | Official API/version compatibility; resource digest/disable/reload and malicious-input tests; no ambient `~/.pi` reads; no broadened tools from an imported role                                   |
| **AG2 — operational primitives**     | Node/Swarm grant, Session, work-item, goal, messaging, claims, worktree, process, schedule and service owners                                                             | Existing reduced behavior reused; parity for cancellation/restart/ownership/receipts and independent review; no Session-local ledger becomes server scheduling truth                               |
| **AG3 — context and adapters**       | Node context/memory/observation/evaluation/provider owners; Agent tool projections                                                                                        | Bounded recall/compaction/context manifests, explicit memory, search/fetch/MCP policy, model selection and redacted telemetry; provider/service dependencies remain approval-gated                 |
| **AG4 — portfolio and presentation** | CLI/TUI, Desktop/client core, Node text/voice and remote capacity                                                                                                         | R1–R9 applicable gates, PF-18–PF-21; text/voice every Session kind, exact same managed history, scales without a model loop/feed per Project                                                       |
| **AG5 — reversible cutover**         | Release/integration owners and user                                                                                                                                       | DF-19/20/21 plus affected DF-00–18; missing required actions resolved or deviations explicitly accepted; clean Maia profile, original Pi untouched, user signs off before launcher/default changes |

Existing domain safeguards take precedence throughout: human-only confirmations,
explicit bounded targets, CAS/idempotency, secret/data policy, no unsupported
local or remote execution fallback, and independent evidence-based acceptance.
Ports cannot weaken them merely to match a permissive source harness.

## Cutover and recovery checklist

1. Record the exact source manifest and verified Maia artifacts/platforms. Keep
   required, optional and explicitly accepted deviations separate; nothing vanishes
   from coverage because an old extension was renamed or absorbed.
2. Run an isolated workday with the old Pi configuration **unreadable to the
   fixture by injected filesystem/loader policy** and no `pi` binary dependency.
   Do not change permissions or rename the user's real `.pi` to prove isolation.
3. Exercise all required workflows through Maia Agent, then the same managed
   Project from Desktop text/voice, laptop workers and the master VPS. Complete
   review, cancellation and unknown-outcome recovery, not just successful launches.
4. Obtain explicit approval for any optional history import, account login,
   remote-host access, paid qualification or live default/launcher switch. Keep
   an unmodified recovery path to Pi; never uninstall it automatically.
5. Rollback restores the chosen launcher/client, not a stale Node database over
   newer work. Reconcile active Maia assignments/effects before stopping or moving
   them. Do not run duplicate schedulers or import new Node state back into Pi.
6. Publish artifact-scoped parity, known limits, executable DF commands, evidence
   and user sign-off. Only then describe Maia Agent as the user's full replacement.

## Source references

Observed local sources: `~/.pi/agent/extensions/README.md`,
`extensions/HEADLESS.md`, direct directory/resource names; exact action bodies,
configuration activation and test outcomes still require AG0 verification.
Official Pi [overview](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/README.md)
and [package documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md)
explain upstream customization; read the exact installed/pinned SDK, extension,
TUI and resource docs/examples before implementation, not just these live links.

Maia owners: [Agent architecture](./architecture.md),
[CLI/action disposition](../reference/cli.md#agent-codex-and-pi-config-capability-disposition),
[Node](../maia-node/architecture.md), [Swarm](../maia-swarm/architecture.md),
[providers](../providers/architecture.md) and [operations](../operations.md).
