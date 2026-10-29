# Architecture

Status: the ownership, layers and `.maia` scopes below are binding. The
operation registry and `maia help --json` record what is implemented today; the
[roadmap](./ROADMAP.md) records what is planned. Choices and their reasons are
in the [decision log](./docs/decisions.md).

## Ownership

Maia is the durable control plane and product harness. The official Pi SDK
supplies the agent loop, model, tool, provider and session primitives
([decision](./docs/decisions.md#d-004)).

| Maia owns                                    | Pi SDK provides                       |
| -------------------------------------------- | ------------------------------------- |
| Workspaces, Projects, execution environments | model and provider integration        |
| Sessions, activations, attempts and workers  | agent loop and model response streams |
| durable Session and turn identities          | conversation-session mechanics        |
| operation schemas and authorization          | tools, Skills, prompts and extensions |
| event order, receipts and recovery           | steering, follow-up and compaction    |
| A2A mapping and external identity            | model-facing context construction     |

The Maia worker runs outside `maia-node` and embeds the Pi SDK behind a narrow
adapter. The Node uses only explicit Maia-owned state and never treats Pi as
containment.

## Product vocabulary

**Workspace** is reserved for the organizational scope in
`Maia → Workspace → Project`. Execution resources are not organizational
layers.

| Concept               | Meaning                                                                    |
| --------------------- | -------------------------------------------------------------------------- |
| Workspace             | Groups Projects; owns shared knowledge and coordinator context             |
| Project               | Owns focused durable work, knowledge and workers; a repository is optional |
| Execution Environment | Project-owned checkout, Git worktree or admitted private working directory |
| Execution Node        | Computer or server hosting execution capacity                              |
| Execution Profile     | Permission and containment policy for execution                            |

Do not use **Container** or **Execution Workspace** as new product labels.
Today's `container.*` (organization) and `workspace.*` (execution) APIs keep
their meaning until the
[versioned naming migration](./docs/reference/contracts.md#workspace-and-execution-environment-naming)
(R1b) moves them to `workspace.*` and `environment.*`. IDs, history and
receipts are preserved.

## Layers

1. `packages/protocol` is the source of truth for operation IDs, Effect
   schemas, errors, events, risk and receipts.
2. `packages/sdk` provides typed clients for the same registry.
3. `apps/cli` is the first complete client and the reference JSON surface.
4. `services/node` owns durable state, transports, ordering, leases and
   projections.
5. `packages/agent` implements the Maia agent on official Pi SDK primitives.
6. Voice, the Tauri-hosted Expo Desktop app, Expo iOS/Android, the
   presentation-only site and remote workers are replaceable clients or
   capacity ([decision](./docs/decisions.md#d-049)).

Maia Node remains TypeScript/Effect. Rust is limited to the terminal screen
engine/client and the native process/PTY host; Desktop retains its Tauri
shell ([D-182](./docs/decisions.md#d-182)). Native hosts are bounded adapters,
and the terminal client uses the registry-generated binding. Authorization,
durable state, orchestration and database migrations stay in the Node.

The external-brain flow today (Claude Code or Codex drives workers through the
`maia` plugin):

```text
  Claude Code or Codex (brain)            a person
  maia plugin: Skill + MCP tools          terminal or Desktop app
         |                                       |
     maia mcp           maia CLI         Desktop (Tauri) and Expo client
         +------------------+--------------------+
                       @maiaos/sdk   (operations from @maiaos/protocol)
                            |  authenticated loopback HTTP
                  Maia Node: one per machine and profile
                  validation, state, events, receipts, accounts
                            |  native process host
             +--------------+--------------+
     Claude Code worker             Codex worker
     (Agent SDK)                    (codex app-server)
     one Git worktree and one named account per Session
```

The Node alone validates, authorizes, stores, executes, orders events and
writes receipts. A brain combines create, start, send, wait, observe,
interrupt, stop and resume in Skills; Maia adds no hidden planner or agent
loop.

[Contracts](./docs/reference/contracts.md) are normative for cross-domain
schemas and evolution; [operations](./docs/operations.md) is normative for
deployment, durability, identity, observability, retention and recovery.
Domain documents may narrow these contracts but never redefine them.

A business mutation never originates in React, Tauri, Expo, a voice prompt,
an A2A handler or a Pi extension; those surfaces submit a protocol operation.
Consequential operations follow the [mutation rules](./AGENTS.md#mutations).

There is no standalone web control application. `apps/client` is the shared
Expo renderer; its web export is local content in `apps/desktop` and a test
artifact. `apps/site` is documentation and marketing only.

## Shared Maia configuration

Maia has two `.maia` scopes. Neither belongs to one component.

| Scope        | Location                | Purpose                                                                            | Versioned |
| ------------ | ----------------------- | ---------------------------------------------------------------------------------- | --------- |
| user/machine | `~/.maia/`              | machine defaults, Project inventory, reusable Agents and Routines, safe references | no        |
| Project      | `<project-root>/.maia/` | portable versioned intent for one Project                                          | yes       |

Today the Node resolves `config.jsonc` and `profiles/<name>.jsonc` from both
scopes (`services/node/src/configuration`), and the agent reads its resources
from `.maia/maia.json` (see [agent resources](#agent-resources)). The layout
below is the target; there are no competing per-component configs such as
`.maia/agent`, `.maia/node` or `.maia/swarm`. The `~/.maia` home itself (installs,
profiles, runtime files) is specified in [release](./docs/release.md)
([decision](./docs/decisions.md#d-042)).

### User-level Swarm inventory

```text
~/.maia/
  config.jsonc          machine-local defaults (Maia coordinator Agent, capacity, timezone, Connection refs)
  projects.jsonc        Project inventory: stable Project ID -> exact root on this machine
  agents/<agent-id>/agent.jsonc
  routines/<routine-id>/routine.jsonc
```

Skills are not in `.maia`: the `skills` CLI installs them where each harness
reads them and pins them in its lock files ([Skills](./docs/skills.md),
[decision](./docs/decisions.md#d-170)).

- The inventory accepts absolute canonical paths only: no globs, environment
  interpolation, home expansion or duplicate active roots. Repository entries
  also record the normalized Git remote and object format; no path string alone
  changes Project identity.
- It holds no credentials, leases, health, Session state or admission results.
  The file is owner-only; locator paths never enter Agent context, provider
  payloads or ordinary trace exports.
- Both files are candidates, not hot-applied truth. Validation produces a
  resolved snapshot and diagnostics; admission applies one exact digest with
  revision compare-and-set and a receipt. Path, capacity, Maia coordinator,
  authority, Connection or provider changes need preview and confirmation.
  Missing entries never delete Projects. Relocation is blocked while a Project
  owns live assignments or unresolved effects. A restart reloads the last
  admitted snapshot.

### Project-local versioned contract

```text
AGENTS.md
skills-lock.json
.agents/skills/<skill-id>/SKILL.md   (and .claude/skills/<skill-id>/SKILL.md)
.maia/
  config.jsonc
  agents/<agent-id>/agent.jsonc, EVAL.md
  routines/<routine-id>/routine.jsonc, EVAL.md
```

| Input                             | Consumer                                | Contract                                                                          |
| --------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------- |
| `.maia/config.jsonc`              | Protocol, Swarm, Node, Agent, Providers | Project identity, defaults, limits, context, maintenance, allowed Connection refs |
| `.maia/agents/*/agent.jsonc`      | Swarm and Agent                         | Agent definitions, tool grants, Skills, peer policy, limits, home-Session intent  |
| `skills-lock.json`, Skill folders | every harness and the Agent             | standard operating procedures, pinned by folder hash ([Skills](./docs/skills.md)) |
| `.maia/routines/*/routine.jsonc`  | Swarm                                   | manual or cron start-or-wake intent and target Agent                              |
| Agent/Routine `EVAL.md`           | Node evaluation                         | evaluator-only rubric, never Agent context                                        |
| root `AGENTS.md`                  | Agent context compiler                  | minimal repository instructions, never authority or configuration                 |

```text
repository .maia candidate
  -> protocol parse and deterministic validation
  -> Swarm admission decision
  -> Node immutable admitted snapshot
  -> bounded Agent, Routine, evaluation and Provider views
```

`packages/protocol` owns the schemas for both scopes. No component rereads an
ambient "latest" file during a managed activation; a source change creates a
new candidate snapshot. Runtime state, tasks, goals, events, receipts, traces,
transcripts, credentials, leases and generated artifacts never belong in
`.maia/`. An optional ignored `.maia/state/exports/` holds explicit redacted
exports and is never read as authority. The prompt contract is one root
`AGENTS.md` plus progressively loaded Skills, with no `rules/` tree
([decision](./docs/decisions.md#d-009)).

## Agent resources

The implemented `maia agent` keeps provider credentials in `~/.maia/auth.json`,
the default model in `~/.maia/config.toml` and Pi's agent directory in
`~/.maia/agent` (`MAIA_HOME` moves all three; `MAIA_AGENT_HOME` moves only the
agent directory). Pi resource discovery is off; Project extensions and Skills
come only from digest-pinned paths in `.maia/maia.json`, and an extension
loading error stops startup. The details are in the
[Agent architecture](./docs/maia-agent/architecture.md#current-implementation).
The target replaces `.maia/maia.json` with the shared scopes above.

## Agents, Swarm and coordinators

- One Maia Agent kernel serves local use and every managed Session. Shared code
  is not a shared brain: Maia, Workspace, Project and worker Sessions each have
  their own principal, history, grants, credentials, budgets and resources
  ([coordinator ownership](./docs/maia-swarm/architecture.md#coordinator-ownership-and-visibility),
  [decision](./docs/decisions.md#d-005)).
- Maia Swarm is not another harness. It decides Project, Routine, Session-tree,
  queue, budget, wake-up and placement policy; the Node owns and enforces the
  durable rows, revisions, events, leases and receipts. Factory, Fleet,
  Workflow, Task-graph, Bot and Subagent are not public runtimes or CLI roots;
  `task` is a Session-local planning tool, and durable nested tasks (S53)
  are run ledger tasks ([D-119](./docs/decisions.md#d-119)).
- Vendor executors (Codex CLI, Claude Code) are the v1 workers
  ([vendor executors](./docs/maia-swarm/external-executors.md)). An external
  brain drives Maia through the public CLI, MCP and Skills
  ([coordination](./docs/maia-swarm/coordination.md)). Maia is the coordination
  hub where any agent or harness delegates to another through a Node
  ([decision](./docs/decisions.md#d-001)).
- Worker accounts are named Connections; model providers are per-provider
  credentials in `~/.maia/auth.json`; one `maia login` covers both
  ([providers](./docs/providers/architecture.md),
  [decision](./docs/decisions.md#d-020)). Voice is optional input and
  output for the exact selected Session
  ([decision](./docs/decisions.md#d-051)).
- Semantic evaluation (Choice, Score, Boolean) is one planned Node service
  ([R10a](./docs/maia-node/architecture.md#shared-semantic-evaluation));
  coordinators use LLM + Jev, workers stay LLM-only
  ([routing](./docs/maia-swarm/architecture.md#router-first-execution-and-attention)).
  Required AI failure blocks only the affected automation; manual controls keep
  working.
- The terminal UI is a replaceable debugging client: local `maia agent` uses Pi
  `InteractiveMode`; planned `maia session attach` (S12) renders the Node
  Session timeline ([decision](./docs/decisions.md#d-035)).

## Authority and state

Project intent lives in `<project-root>/.maia`; machine inventory and reusable
user configuration live in `~/.maia`. Authoritative runtime data (tasks,
goals, events, receipts, traces, evaluations) lives in Node state under exact
Project and Session IDs. Pi JSONL files and Pi Session IDs are never
authoritative.

"All data possible" means all policy-permitted structured evidence, never
secrets or indiscriminate content capture. Raw audio and private content stay
excluded by default. Every authoritative transition has durable correlation
evidence and a live Node projection; secrets, hidden reasoning, raw audio and
forbidden content stay unobservable. Clients, Swarm, evaluators and exporters
read shared Node projections and cursors, never worker-owned streams
([decision](./docs/decisions.md#d-008)).

## Networking and process boundaries

- The Node binds to loopback by default; tailnet reachability never replaces
  authentication, and Funnel is off ([decision](./docs/decisions.md#d-007)).
- `@maiaos/agent` builds one official-Pi worker process with a bounded,
  versioned NDJSON protocol, explicit resource loading, in-memory Pi state,
  idempotent requests and interruption acknowledgement.
- Node Sessions run two kinds of runtime: Pi (the official Pi RPC mode on
  macOS, that managed worker under hard containment on Linux and Windows), and
  vendor executor Sessions (`claude-code`, `codex-cli`) bound to one named
  account Connection. When the caller names only the executor kind, the Node picks the
  least-used account ([decision](./docs/decisions.md#d-021)).
  Other legacy Session runtimes fail closed.
- Workers run under the Node's process manager and containment tiers
  ([process tiers](./docs/decisions.md#d-018),
  [Linux host](./docs/decisions.md#d-019)).
