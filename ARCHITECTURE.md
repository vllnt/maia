# Architecture

## Ownership

Maia is the durable control plane and product harness. The official Pi SDK is the foundation for Maia's agent-loop, model, tool, provider, and session primitives.

| Maia harness and control plane own               | Pi SDK provides                        |
| ------------------------------------------------ | -------------------------------------- |
| Workspaces, Projects, and execution environments | model/provider integration             |
| Sessions, activations, attempts, and workers     | agent loop and model response streams  |
| durable session and turn identities              | conversation-session mechanics         |
| operation schemas and authorization              | tools, skills, prompts, and extensions |
| event order, receipts, and recovery              | steering, follow-up, and compaction    |
| A2A mapping and external identity                | model-facing context construction      |

The Maia harness worker runs outside `maia-node` and embeds Pi SDK behind a narrow adapter. The node uses only explicit Maia-owned state and does not treat Pi SDK as containment.

## Product vocabulary

Reserve **Workspace** for the organizational scope in `Maia → Workspace → Project`.
Execution resources are not additional organizational layers:

| Concept               | Meaning                                                                    |
| --------------------- | -------------------------------------------------------------------------- |
| Workspace             | Groups Projects; owns shared knowledge and coordinator context             |
| Project               | Owns focused durable work, knowledge and workers; a repository is optional |
| Execution Environment | Project-owned checkout, Git worktree or admitted private working directory |
| Execution Node        | Computer/server hosting execution capacity                                 |
| Execution Profile     | Permission and containment policy for execution                            |

Avoid **Container** and **Execution Workspace** as new product labels. Current
`container.*` organizational APIs and `workspace.*` execution APIs remain unchanged.
The approved target is `workspace.*` for organization and `environment.*` for
execution, through the [versioned naming migration](./docs/reference/contracts.md#workspace-and-execution-environment-naming).
Existing IDs, history and receipts are preserved; terminology alone neither
migrates data nor qualifies repository-free execution or containment.

## Layers

1. `packages/protocol` is the source of truth for operation identifiers, Effect schemas, errors, events, risk, and receipts.
2. `packages/sdk` provides typed clients for the same registry.
3. `apps/cli` is the first complete client and the reference JSON surface.
4. `services/node` owns durable state, IPC, ordering, leases, and projections.
5. `packages/agent` implements the default Maia agent on official Pi SDK primitives.
6. Voice, the Tauri-hosted Expo Desktop application, Expo iOS/Android clients,
   the presentation-only site, and remote workers remain replaceable clients
   or capacity.

Cross-domain schemas and evolution are normative in
[`docs/reference/contracts.md`](./docs/reference/contracts.md). Deployment,
durability, identity, observability, retention, SLOs, and recovery are normative
in [`docs/operations.md`](./docs/operations.md). Domain architecture documents
may narrow these contracts but cannot redefine them.

A business mutation never originates directly in React, Tauri, Expo, a voice prompt, an A2A handler, or a Pi extension. Those surfaces submit a protocol operation to Maia.

There is no standalone web control application. `apps/client` is the shared
Expo product renderer; its web export is embedded as local content by
`apps/desktop` and exercised as a test artifact. The public `apps/site` owns
documentation and marketing only. The desktop/mobile client contract is in
[`docs/clients/architecture.md`](./docs/clients/architecture.md).

## Mutation contract

Consequential operations follow:

1. preview normalized input and exact targets;
2. bind explicit confirmation to actor, operation, input digest, revisions, target set, and expiry;
3. apply with compare-and-set and one idempotency key;
4. reconcile an existing receipt before retrying;
5. emit ordered events and a receipt;
6. prefer hold, drain, disable, archive, or revoke over deletion.

## Shared Maia configuration

Maia has two explicit `.maia` scopes. They serve different purposes and neither belongs exclusively to Maia Agent.

| Scope        | Location                | Purpose                                                                                                       | Versioned with a repository |
| ------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------- |
| user/machine | `~/.maia/`              | Swarm inventory, machine-local defaults, reusable user Agents/Skills/Routines, and safe Connection references | no                          |
| Project      | `<project-root>/.maia/` | portable versioned intent for one Project                                                                     | yes                         |

There are no competing Project configs such as `.maia/agent`, `.maia/node`, or `.maia/swarm`.

### User-level Swarm inventory

```text
~/.maia/
  config.jsonc
  projects.jsonc
  agents/
    <agent-id>/agent.jsonc
  skills/
    <skill-id>/SKILL.md
  routines/
    <routine-id>/routine.jsonc
```

`~/.maia/config.jsonc` contains machine-local Swarm defaults such as the Administrator Agent reference, capacity ceilings, default timezone, and default safe Connection references. `~/.maia/projects.jsonc` is the desired locator inventory connecting stable Project IDs to exact repository or directory roots on this machine.

```jsonc
{
  "schemaVersion": "maia.user-config.v1",
  "swarm": {
    "administratorAgentRef": "user:administrator",
    "defaultTimezone": "Europe/Paris",
    "capacity": {
      "maxActiveProjects": 32,
      "maxLiveSessions": 256,
      "maxConcurrentActivations": 32,
    },
  },
  "defaults": {
    "connectionRef": "user:codex-work",
  },
}
```

```jsonc
{
  "schemaVersion": "maia.user-project-inventory.v1",
  "projects": [
    {
      "projectId": "project_01J7F9Q2M4N6P8R0",
      "projectKey": "maiaos",
      "rootPath": "/Users/example/Github/maiaos",
      "workspaceKind": "repository",
    },
  ],
}
```

The inventory accepts absolute canonical paths only—no globs, environment interpolation, implicit home expansion, or duplicate active roots. It contains no credentials, worker leases, health, Session state, or admission result. The file and its parent directory are owner-only by default; locator paths are operator metadata and never enter Agent context, provider payloads, or ordinary trace exports.

Repository entries additionally record normalized Git remote and object format
when available. Clone, move, worktree, and relocation decisions compare both
filesystem and Git evidence; no path string alone changes Project identity.

Like the Project inventory, `~/.maia/config.jsonc` is a candidate rather than hot-applied truth. `maia config validate --scope user` produces a resolved snapshot and diagnostics; `maia config admit --scope user` applies one exact digest with revision CAS and a receipt. Capacity, Administrator, authority, Connection, or provider changes use preview and confirmation. Node restart reloads the last admitted snapshot, not unadmitted editor contents.

The file is desired operator configuration, not live Swarm truth. `maia project inventory` validates it and produces an exact digest/diff. `maia project sync` applies an exact inventory digest through preview, explicit confirmation when paths change, registry CAS, idempotency, events, and a receipt. `maia project add` is only an ergonomic single-entry composer for the same inventory-sync operation; it is not a second Project writer. Missing entries do not delete Projects; removal is a separate future archive/hold operation. Relocation is blocked while a Project owns live assignments or unresolved effects; the operator must hold/drain and reconcile it first. Node's Project registry remains authoritative after sync, so an editor save cannot silently relocate running work.

### Project-local versioned contract

The repository-level `.maia/` directory is the single versioned Project contract for Maia as a whole.

```text
AGENTS.md
.maia/
  config.jsonc
  agents/
    <agent-id>/
      agent.jsonc
      EVAL.md
  skills/
    <skill-id>/
      SKILL.md
  routines/
    <routine-id>/
      routine.jsonc
      EVAL.md
```

| Shared input                     | Primary consumer                        | Contract                                                                                                      |
| -------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `.maia/config.jsonc`             | Protocol, Swarm, Node, Agent, Providers | Project identity, defaults, limits, context, maintenance, allowed Connection references, and admission policy |
| `.maia/agents/*/agent.jsonc`     | Swarm and Agent                         | versioned Agent definitions, tool grants, Skills, peer policy, limits, and home-Session intent                |
| `.maia/skills/*/SKILL.md`        | Agent                                   | eligible task procedures loaded progressively by exact ID                                                     |
| `.maia/routines/*/routine.jsonc` | Swarm                                   | manual/cron start-or-wake intent and target Agent                                                             |
| Agent/Routine `EVAL.md`          | Node evaluation boundary                | evaluator-only rubric; never operational Agent context                                                        |
| root `AGENTS.md`                 | Agent context compiler                  | minimal stable repository instructions; never authority or configuration                                      |

`packages/protocol` owns the closed schemas and reference grammar for both scopes. Swarm compiles the user inventory plus each candidate Project tree and decides admission policy. Node atomically persists inventory and Project snapshots, resource digests, revisions, events, and receipts. Agent receives only its resolved activation view. Providers resolves only admitted named Connection/executor references; credential material remains in Node/operator secret storage.

```text
repository .maia candidate
  -> protocol parse and deterministic validation
  -> Swarm admission decision
  -> Node immutable admitted snapshot
  -> bounded Agent, Routine, evaluation, and Provider views
```

No component rereads an ambient “latest” Project file during a managed activation. A source change creates a new candidate snapshot; it does not silently alter running Sessions. Local non-durable Agent mode compiles the same schemas into an in-memory snapshot without claiming Node admission or persistence.

Runtime state, Session/task/goal records, events, receipts, traces, transcripts, provider credentials, Project registration, worker leases, and generated artifacts never belong in the versioned `.maia/` contract. An optional ignored `.maia/state/exports/` contains explicit redacted exports only and is never read as authority.

## Agent resources

The currently implemented `maia agent` foundation creates Pi services explicitly:

- provider credentials come from `~/.maia/auth.json`, the default model from
  `~/.maia/config.toml`, and Pi's agent directory is `~/.maia/agent`
  (`MAIA_HOME` moves all three; `MAIA_AGENT_HOME` moves only the agent
  directory);
- settings are host-owned and loaded only from explicit Maia paths;
- built-in extensions are inline reviewed factories;
- project extension and skill paths come only from `.maia/maia.json`;
- every project path remains below `.maia` and matches its configured digest;
- symbolic links in pinned resources are rejected;
- applicable `AGENTS.md` files are loaded as context only.

Load order is deterministic: Maia built-ins, then configured project resources. Extension loading errors stop startup.

The target migration replaces the implementation-specific `~/.maia/agent` and `.maia/maia.json` ownership model with the shared user and Project scopes above. Agent-specific code consumes a resolved view; it does not own another configuration root.

### Agent and swarm boundary

The implemented `maia agent` foundation embeds the official Pi SDK while durable
managed activation remains incomplete. The target reuses one `MaiaAgentKernel`
implementation for local execution and independently owned Maia/global, Workspace,
Project and worker Sessions. Shared code is not a shared brain: each has its own
principal, history/context, grants, credential access, budgets and resources.

The [coordinator ownership contract](./docs/maia-swarm/architecture.md#coordinator-ownership-and-visibility)
sets strict discovery ceilings: Maia knows its authorized Workspaces/permitted
summaries; a Workspace knows only its own Projects; a Project cannot discover
siblings. Cross-scope collaboration is parent-mediated, not a direct peer bridge.
The human client's wider portfolio access never becomes coordinator authority.
Global/Workspace owner schemas and preserving migrations must exist before their
activation; no synthetic operator Project or implicit grant simulates isolation.
Node enforces all owners as one trusted authority. Separate processes alone do
not prove [runtime isolation](./docs/maia-node/architecture.md#coordinator-owner-isolation).

Maia Swarm is not another harness. It is the higher-level orchestration and admission service over the same native Agent kernel plus explicit external executor adapters. Swarm decides Project, Routine, Session-tree, queue, budget, wakeup, and placement policy; Maia Node owns and enforces their durable rows, revisions, events, leases, and receipts. Factory, Fleet, Workflow, Task-graph, Bot, and Subagent are not separate public runtimes or CLI roots; `task` remains a Session-local planning tool.

The target project prompt contract has no `rules/` tree: one root `AGENTS.md` loads at Session start, nested loading is disabled by default and resolves only the nearest file for an explicitly enabled path scope, and Skill bodies load progressively by exact eligible ID. Existing `.maia/maia.json` resource behavior remains an implementation fact until the documented migration is delivered.

Providers and hosted executors use named secret-backed Connections. Codex and
Vercel AI Gateway provide models to the native kernel; Cursor Cloud is a complete
external Agent Session executor. Voice is optional input/output for the exact
selected admitted Session, not a mandatory Administrator hop or another harness.

The planned [shared semantic evaluation service](./docs/maia-node/architecture.md#shared-semantic-evaluation)
exposes Choice, Score and Boolean probability through one Node Effect owner.
[One scoped coordinator implementation](./docs/maia-swarm/architecture.md#router-first-execution-and-attention)
serves Maia, Workspace and Project roles with LLM + Jev; execution workers remain
LLM-only with centrally prepared context and model/effort setup. The same service
supports routing, priority and selective feedback. Jev judges bounded permitted
state, not permissions or execution success. Required AI dependency failure blocks
affected automation, while deterministic manual controls and lifecycle tracking
remain available. Bounded plans, linked journals and two logical queues reuse
existing Node primitives rather than introducing a workflow engine.
[Authoritative graph snapshots](./docs/maia-node/architecture.md#authoritative-graph-snapshots-and-semantic-views)
come from Node records; Jev may suggest relevant nodes/components but cannot invent
facts. R10a is the callable foundation; R10b separately qualifies adaptive consumers.
These are delivery contracts, not installed SDK, runtime or quality claims.

The basic terminal UI is a replaceable debugging client. Local `maia agent`
uses Pi SDK `InteractiveMode`; durable `maia session attach` uses a minimal Pi
TUI renderer over the Node Session timeline. It owns no durable state, policy,
or telemetry truth. Mobile, desktop, and voice consume the same SDK
snapshot/event projections.

The complete target boundaries are in [`docs/maia-agent/architecture.md`](./docs/maia-agent/architecture.md), [`docs/maia-node/architecture.md`](./docs/maia-node/architecture.md), [`docs/maia-swarm/architecture.md`](./docs/maia-swarm/architecture.md), [`docs/providers/architecture.md`](./docs/providers/architecture.md), and [`docs/clients/architecture.md`](./docs/clients/architecture.md). Launch flags, interactive Agent commands, every model tool/input/output example, the target CLI, and the source-capability disposition are documented once in [`docs/reference/cli.md`](./docs/reference/cli.md), not in a compatibility layer. These documents distinguish target contracts from implemented behavior.

## Decision register

These v1 decisions are closed for implementation. Changing one requires a
reviewed architecture decision that names the evidence, migration, rollback,
and affected operation contracts.

| Decision               | V1 choice                                                                                         | Reconsider only when                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Agent kernel           | one `MaiaAgentKernel` over official Pi SDK packages; no separate Swarm harness                    | an external executor needs a new adapter, not a second native kernel       |
| Control plane          | one authoritative Control Node; Swarm services run in-process                                     | measured capacity or a second deployment consumer justifies extraction     |
| Coordinator ownership  | distinct Maia/Workspace/Project principals; strict discovery ceilings; parent-mediated delegation | explicit reviewed ownership migration, never a prompt/tool convenience     |
| Durable store          | local SQLite plus projected JSONL evidence and encrypted artifacts                                | qualified HA requirements exceed backup/recovery objectives                |
| Worker state           | disposable fenced workers; no replicated control-plane state                                      | never by convenience; authority semantics must remain identical            |
| Terminal UI            | thin `PiTuiRenderer` debugging client over Session projections                                    | another renderer implements the same SDK contract better                   |
| Observability          | mandatory unsampled lifecycle edges; no unobservable authoritative transition                     | required evidence classification or privacy policy becomes stricter        |
| Streaming              | Node-owned partitioned observation plane; clients/processors never subscribe to workers directly  | measured load justifies a contract-compatible extracted broker             |
| Secrets                | macOS Keychain is the only managed v1 backend                                                     | a platform-specific `SecretStore` passes equivalent conformance            |
| Process execution      | managed read-only; unsandboxed tools only in explicit local foreground mode                       | a concrete OS containment adapter passes escape and fault qualification    |
| Agent interoperability | A2A v1 at the external boundary; Maia operations internally                                       | a newer standard version has an explicit compatibility migration           |
| Voice                  | same-target optional Session input/output; WebRTC preferred; normal confirmation                  | transport/model evidence changes, never to bypass owner scope or authority |
| Product clients        | Desktop-first: Tauri macOS host plus shared Expo renderer; Expo native mobile; no web control app | a measured platform failure justifies a reviewed replacement boundary      |
| Visual topology        | accessible 2D Swarm Canvas; optional qualified 3D renderer over the same projection               | 3D passes identical scale, accessibility, power, and recovery gates        |
| Networking             | loopback by default; authenticated mTLS on tailnet; no Funnel/public ingress                      | an explicit public threat model and ingress slice is approved              |
| Configuration          | one root `AGENTS.md`, progressive exact-ID Skills, no `rules/` tree                               | measured evidence shows the minimal context contract is insufficient       |

## Authority and state

All project-local Maia files are under `<project-root>/.maia`; machine-local Swarm inventory and reusable user configuration are under `~/.maia`.

Versioned project intent and digest-pinned resources live directly under `.maia`. Authoritative runtime data, including Session tasks/goals, events, receipts, traces, and evaluations, lives in the platform Maia state directory under exact Project and Session IDs. An optional ignored `.maia/state/exports/` may receive explicit redacted exports, but Node never reads it as authority. Pi JSONL files and disposable Pi Session IDs are never authoritative.

Transcripts are valuable observability and eval inputs, but "all data possible" means all policy-permitted structured evidence—not secrets or indiscriminate content capture. Schemas, provenance, redaction, consent, access control, retention, deletion, encryption, and bounded storage apply before telemetry or eval reuse. Raw audio and customer/private content remain excluded by default.

The observability invariant is stronger than best-effort logging: every
authoritative command, transition, activation, attempt, effect, message, tick,
assignment, provider attempt, confirmation, and recovery decision has durable
correlation evidence and a live Node projection. A missing required edge blocks
consequential admission. Secrets, hidden reasoning, raw audio, and forbidden
content remain intentionally unobservable.

Node automatically exposes authorized observations for every Session and
system domain. Authoritative records use the operation/event transaction;
diagnostic logs and deltas use bounded non-blocking batches with explicit
coalescing/gap evidence. Applications, Swarm, evaluators, and exporters consume
shared partitioned Node projections and cursors, never worker-owned streams.

The server owns durable identifiers and revisions. Client caches are projections and cannot overwrite newer server state. Unbounded mutation selectors such as `all` are not valid authority.

## Networking and process boundaries

The node binds to loopback by default. Tailnet reachability does not replace authentication or authorization, and Funnel is not enabled by default.

`@maiaos/agent` builds one official-Pi worker process with a bounded, versioned NDJSON protocol, explicit resource loading, in-memory Pi state, idempotent request handling, and interruption acknowledgment. Node Sessions activate two kinds of runtime: that managed-Pi service, and vendor executor Sessions (`claude-code`, `codex-cli`) bound to one named account Connection, which the Node picks by usage when the caller names only the executor kind. Other legacy Session runtimes fail closed. The unused installed-harness version detector has been removed. Separately registered probes, integration authorization, filesystem inventory, process-authority compatibility, and durable legacy readers remain outside the Session lifecycle.

## Verification

The minimum repository gate is:

```sh
pnpm check:quality
pnpm test
```

Changed operation contracts also require protocol, CLI, SDK, node, and documentation agreement.
