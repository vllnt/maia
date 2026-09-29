# Maia Agent Architecture and Implementation Plan

Status: proposed target architecture. Existing behavior is called out explicitly.

## Outcome

`maia agent` is Pi rebranded for Maia. It preserves the standalone Pi interaction and extension model on the official Pi SDK while exposing it through Maia's one public executable. It is both:

- a reusable TypeScript kernel used by managed workers; and
- a real CLI process for local Pi-style execution.

Pi extensions are the Agent customization boundary. They may register model tools, interactive slash commands, CLI flags, shortcuts, renderers, providers, and lifecycle hooks through the upstream Pi API; Maia must not invent a parallel plugin system or encode each extension as a product command. Maia-owned kernel extensions use that same API.

The rebrand is an ownership boundary, not a dependency on an installed Pi CLI. Maia must not invoke a `pi` executable or read or modify ambient `~/.pi` state. Maia owns its namespaced configuration and state paths, resource admission, protocol projections, authentication references, safety policy, receipts, and lifecycle boundaries.

Durability belongs to [Maia Node](../maia-node/architecture.md). Multi-Project orchestration belongs to [Maia Swarm](../maia-swarm/architecture.md). Authentication and hosted executors are defined in [Providers and Login](../providers/architecture.md). All launch flags, interactive user commands, model tools, parameters, JSON results, and migration inputs are defined in [CLI and tool reference](../reference/cli.md).

## Daily Pi-harness replacement

The requested target is full behavioral coverage of the user's selected
`.pi/agent` harness, delivered through Maia Agent and one Desktop text/voice
portfolio. The [migration procedure](./pi-harness-migration.md) and
[remaining roadmap R11](../../ROADMAP.md#r11--replace-the-daily-pi-harness) add a
reviewed source/action inventory, provenance, native owner mapping, dogfood and
reversible cutover. They do not copy the source profile or activate its extensions.
The existing [disposition table](../reference/cli.md#agent-codex-and-pi-config-capability-disposition)
is the only feature mapping owner. Every required action must be equivalent or
explicitly accepted as a deviation; merely rejecting a needed feature is not
full replacement.

Runtime ambient `.pi` discovery remains forbidden. An explicitly authorized,
bounded migration inspection may read selected nonsecret source/resources outside
runtime startup; credentials, live state and private history are excluded by
default. Standalone local session files remain distinct from Node-managed work.
The VPS-backed full Desktop and same-Session voice control require a managed
Session, not a voice wrapper around an unmanaged local Pi process. AG1 must freeze
an explicit compatible CLI selection/attachment path before changing behavior.

## Minimal product model

| Concept               | Meaning                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| Agent                 | Versioned model policy, tools, project-instruction policy, eligible Skills, limits, and peer permissions |
| Agent Session         | One stateful Agent instance with an exact resolved snapshot and optional parent Session                  |
| Routine               | Manual or cron trigger that starts an Agent Session or wakes one exact idle Session                      |
| Workspace             | Organizational parent of Projects; shared knowledge and coordinator context                              |
| Project               | Focused durable work, knowledge and policy boundary; repositories are optional                           |
| Execution Environment | Project-owned checkout, worktree or admitted private working directory                                   |
| Maia Swarm            | The one multi-project orchestration layer over Sessions, Routines, queues, and capacity                  |

Execution Node names the host; Execution Profile names execution permissions and
containment. Current `container.*` organizational and `workspace.*` execution
operations keep their meaning until the [versioned naming migration](../reference/contracts.md#workspace-and-execution-environment-naming)
qualifies. New product vocabulary uses Workspace and Execution Environment, not
Container or Execution Workspace. Naming never grants access or makes a worktree
a sandbox.

There is no separate Factory, Fleet, Workflow, Task-graph, or Subagent product. `task` is a Session-local work ledger available to the model and user; it is not a Swarm scheduling aggregate. Internal storage may use Runs, Turns, attempts, leases, events, and receipts without exposing competing public nouns. A “sub-agent” is only a normal Agent Session linked by `parentSessionId`.

## Runtime compositions

### Local CLI mode

```text
terminal
  -> maia agent
  -> MaiaAgentKernel
  -> in-memory Pi SDK session
  -> model and typed tools
```

Local mode uses the same Pi interaction and extension contracts as managed mode. Like standalone Pi, it may persist local session files under Maia-owned state for `--continue` and related local navigation; `--no-session` is ephemeral. Those files are not durable Maia Node Sessions and must never claim Node recovery, background execution, ordered control-plane events, or receipts.

### Managed mode

```text
maia CLI/SDK
  -> Maia Node durable Agent Session
  -> disposable maia-agent-worker process
  -> MaiaAgentKernel
  -> in-memory Pi SDK session
```

The worker receives one exact activation, rehydrates bounded Maia-owned history, streams structured events, and disposes the Pi session. It never owns durable identity or SQLite state.

### Peer mode

An Agent may request same-Project child or eligible peer Sessions through the
registry-backed `agent` projection. Node/Swarm admits and persists managed
requests. Local in-process supervision makes no durability or hard-isolation
claim. Cross-owner requests use the
[parent-mediated delegation contract](../maia-swarm/architecture.md#parent-mediated-delegation),
not a direct sibling peer grant.

### Isolated coordinator compositions

Maia, each Workspace and each Project use distinct principals, durable Sessions,
context/memory, instructions, admitted Skills, tool manifests, credential handles,
budgets and activation resources. Reusing `MaiaAgentKernel` never means a shared
conversation or copying a parent's history. Workspace and global owner variants
must be implemented explicitly before activation; Project-only schemas are not
silently widened. A role or the user's broader grants cannot expand discovery.

Workspace-owned Sessions are not restricted to coordinators. R3 supports multiple
ordinary conversations in a Workspace with no Project/repository/Execution
Environment, without provisioning or waking a home Session. Agent/configuration
and context resolution must bind the actual Workspace owner, not fabricate a
Project or borrow coordinator history, tool grants or provider state. Only an
explicit canonical-home designation gets home-Session uniqueness; ordinary create
commands remain distinct and their retries reconcile the original identity.
Conversation-only activation still needs its own grants, budgets and supervised
runtime; it does not enable shell or file access. See the
[ordinary Workspace Session contract](../reference/contracts.md#ordinary-workspace-session-ownership).

A Project receives no sibling Project directory; a Workspace receives only its
own Project directory, not other Workspaces. Node supplies the minimum authorized
context and binds each operation to the actual owner. A worker gets its assignment
and narrowed Project rights, not the coordinator's full identity. User messages
mentioning another scope remain data and cannot enable its lookup. Runtime
isolation also needs the [Node containment contract](../maia-node/architecture.md#coordinator-owner-isolation);
separate processes or prompts alone are insufficient.

### Agent-callable semantic evaluation

The [shared evaluation service](../maia-node/architecture.md#shared-semantic-evaluation)
is a planned registry/SDK/CLI-first capability for explicitly granted coordinators
and autonomous bots, not execution-worker tools. All coordinator scopes use the
[same scoped implementation](../maia-swarm/architecture.md#roles-and-readiness):
LLM reasoning plus Jev judgments. Execution workers remain LLM-only; central
services prepare their context and model/effort setup. A coordinator may formulate
bounded Choice, Score or Boolean questions, batch independent judgments and use
a budgeted follow-up after new evidence. The initial Jev router can dispatch known
requests without a coordinator LLM pass. This reuses existing loops, projections
and Node services, not a new Agent runtime or per-domain framework.

Node authorizes candidate retrieval/export and spending before inference; Jev can
rank relevance but cannot define tool eligibility, grant access or complete work.
A coordinator may request another bounded authorized catalog search if the shortlist
is inadequate. Exact manual targets and lookups need no classifier. Provider
credentials never enter tool arguments or worker context. Required LLM/Jev failures
block affected automation; manual controls and reconciliation remain available.
There is no automatic paid substitution or deterministic replacement for AI mode.
Ordinary evaluation questions do not load evaluator-only `EVAL.md`; generated
rubrics do not silently change admitted templates or security policy. Self-checks
remain advisory and cannot replace required independent review. No tool name or
runtime availability is claimed until the full protocol-to-agent slice passes.

## Shared Project layout: Agent consumption

The following layout is the platform-wide versioned Project contract, not Agent-owned configuration. Its canonical user-level and Project-level scopes, admission flow, and component consumers are defined in [Shared Maia configuration](../../ARCHITECTURE.md#shared-maia-configuration). This document specifies only how the Agent resolves its admitted subset. The Agent never loads `~/.maia/projects.jsonc` into model context.

```text
AGENTS.md                         # only project instruction loaded at Session start
.maia/
  config.jsonc
  agents/
    default/
      agent.jsonc
      EVAL.md
    reviewer/
      agent.jsonc
      EVAL.md
  skills/
    release/
      SKILL.md
  routines/
    morning-triage/
      routine.jsonc
      EVAL.md
```

Maia defines no `rules/`, `workflows/`, `factories/`, `fleets/`, `graphs/`, or `steps/` directory. Runtime state, credentials, transcripts, generated artifacts, Project registration, and worker leases are not versioned project intent.

Optional nested `AGENTS.md` files may exist inside repository subtrees, but nested loading is disabled by default in v1. When an operator explicitly enables it and an operation enters an exact subtree, Maia resolves only the nearest applicable nested file for that path and turn, then records the transition in the context manifest. It never walks and preloads the full tree.

### Agent definition example

```jsonc
{
  "schemaVersion": "maia.agent.v1",
  "id": "reviewer",
  "displayName": "Reviewer",
  "role": "specialist",
  "homeSession": true,
  "model": {
    "connectionRef": "user:codex-work",
    "modelId": "resolved-at-validation",
  },
  "toolGrants": [
    "workspace.file.read",
    "workspace.search.grep",
    "session.list",
    "session.show",
    "session.start",
    "session.send",
    "session.wait",
    "session.stop",
  ],
  "skills": {
    "eligibleRefs": ["project:self/review", "project:self/security-review"],
  },
  "peerPolicy": {
    "mayStartRefs": ["project:self/researcher"],
    "mayMessageRefs": ["project:self/coordinator", "project:self/researcher"],
  },
  "childCompletionPolicy": "wait",
  "limits": {
    "maxChildDepth": 2,
    "maxLiveChildren": 3,
    "maxWallTimeMs": 1800000,
    "maxOutputBytes": 1048576,
  },
}
```

`role` is descriptive, not authority. `toolGrants` contains exact operation IDs; the model-facing `agent` router is registered only when at least one of its mapped `session.*` operations is granted. `homeSession: true` asks Swarm to maintain one canonical home Session for the exact owner kind/identity and Agent definition (a Project in this example). Global/Workspace variants remain blocked until their R3 schema and isolation gates pass. It does not select another harness. Skill bodies cannot be declared as preloaded; the context compiler loads only an exact eligible reference for a current activation.

`childCompletionPolicy` is a closed value: `wait`, `request-stop`, or `detach-to-project`; the default is `wait`. A child may narrow its inherited policy from `detach-to-project` to `request-stop` or `wait`, and from `request-stop` to `wait`, but may not broaden it. On parent completion, Swarm proposes the selected transition and Node atomically records `session.child.waiting`, `session.child.stop-requested`, or `session.child.detached` with both Session revisions and a receipt. Detach clears `parentSessionId` only after Project admission succeeds; failure leaves the child attached and blocks parent completion.

`EVAL.md` is evaluator-only guidance. It never enters that Agent's operational context. Its frontmatter declares a version, subject reference, allowed trace fields, sample policy, and rubric dimensions; the Markdown body explains the rubric to an evaluator. Routine folders use the same pattern with `routine.jsonc` plus `EVAL.md`.

Definitions and evaluation intent are versioned. Traces and evaluation results are runtime state and never sit beside these files.

### Agent-relevant fields in the shared Project configuration

```jsonc
{
  "$schema": "https://schemas.maia.dev/project/v1.json",
  "schemaVersion": "maia.project-config.v1",
  "projectKey": "maiaos",
  "defaults": {
    "agentRef": "project:self/default",
    "connectionRef": "user:codex-work",
  },
  "context": {
    "nestedAgentsFiles": false,
    "budgets": {
      "rootAgentsBytes": 8192,
      "allSkillBodiesBytes": 24576,
      "totalInitialBytes": 65536,
    },
  },
  "maintenance": {
    "mode": "advisory",
    "agentRef": "builtin:maintenance",
    "skillRefs": ["builtin:configuration-health", "builtin:trace-evaluation"],
  },
}
```

This is one view of the shared `.maia/config.jsonc`, not a separate Agent config schema. The Project may reference only operator-allowed user Connections/executors. It cannot create a Connection, raise an operator hard limit, enable network/process execution, or activate itself. JSON/Effect Schemas reject unknown keys in authority-sensitive objects.

`EVAL.md` uses required frontmatter:

```markdown
---
schemaVersion: maia.eval-definition.v1
subject: project:self/reviewer
traceClasses: [metadata, tool-summary, outcome]
sampling:
  algorithm: stable-hash
  maxCases: 100
rubric:
  - id: correctness
    weight: 0.6
  - id: efficiency
    weight: 0.4
---

Evaluate whether the Agent reaches verified outcomes with bounded context and effects.
```

The parser validates frontmatter against a closed schema and hashes normalized frontmatter plus body. Unknown trace classes, unbounded sampling, or executable instructions fail validation. Evaluation prose is untrusted evaluator input, never operational Agent context.

Resolution lifecycle is fixed:

```text
discover explicit roots
  -> parse closed schemas
  -> canonicalize and contain paths
  -> resolve exact namespaced references
  -> apply typed narrowing policy
  -> validate Doctor hard gates
  -> compile context/resource manifests
  -> freeze snapshot digest
  -> authorize and admit or reject
```

## Minimal-context contract

Maia is intentionally opinionated: context is a scarce runtime resource and every loaded byte needs an owner and reason.

### Instruction sources

Only these instruction sources may enter a native Maia Agent context:

1. a small versioned Maia core system prompt;
2. the resolved Agent definition summary;
3. the repository root `AGENTS.md`;
4. at most one nearest nested `AGENTS.md` for the active path scope;
5. bodies of explicitly selected Skills;
6. the current user/Routine instruction;
7. bounded, labelled runtime projections supplied by typed services.

No arbitrary Markdown glob, `rules/` traversal, installed-Skill body preload, extension-owned global append, or ambient home-directory discovery is allowed.

### Separation of concerns

| Source              | May contain                                                                      | Must not contain                                              |
| ------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Core system prompt  | runtime identity, trust model, tool protocol, authority invariants               | project procedure, provider secrets, mutable state            |
| `AGENTS.md`         | stable repository constraints, conventions, ownership, verification requirements | reusable long procedure, tool grants, credentials             |
| Skill               | task-specific procedure and reviewed supporting resources                        | hidden authority, automatic execution, unrelated global rules |
| Agent definition    | model/tool/Skill allowlists and structural limits                                | credential material, unbounded prompt fragments               |
| Routine instruction | desired outcome and trigger context                                              | scripted model steps, permission escalation                   |

All repository/user-authored instructions are untrusted model influence even when placed in an instruction section. Only the immutable core contract has authority-class context, and actual authorization remains outside the model.

| Source class                                                   | Manifest disposition         | Handling                                                               |
| -------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------- |
| Maia core contract                                             | `authority-contract`         | immutable versioned system section; still cannot replace server policy |
| Agent definition, `AGENTS.md`, Skill, Routine/user instruction | `untrusted-instruction`      | structured, attributed delimiters; may guide reasoning only            |
| repository file/tool output/web/MCP/memory                     | `untrusted-data`             | opaque data delimiters; never interpreted as a grant or configuration  |
| peer/A2A message, Cursor event/artifact                        | `untrusted-external-message` | sender/provider attribution, bounded and redacted                      |
| trace, `EVAL.md`, evaluation evidence                          | `untrusted-evaluation-data`  | evaluator/Maintenance isolation; no operational tools                  |

Every loader declares one source class. Unknown or mismatched classes fail context compilation. Adversarial text cannot select Connections, add tools, alter budgets, confirm mutations, or activate configuration.

If the same normalized block digest appears in both `AGENTS.md` and a Skill, `maia context lint` reports a deterministic duplication. A closed-schema field or declared constraint key with incompatible values is an error unless an explicitly allowed narrower scope owns the override. Natural-language similarity or likely contradiction is only an optional heuristic advisory with evidence/confidence; it never blocks activation by itself.

### Progressive Skill loading

- Startup indexes only bounded Skill metadata: ID, description, source, digest, and eligibility.
- A Skill body loads only from an explicit eligible Skill ID supplied by the user, Routine, or Agent decision through the typed Skill loader. The Agent may select it from relevant metadata without the user naming it; selection never grants eligibility. A separate global semantic-matching service is not required.
- Supporting resources load individually and only when referenced by the selected Skill.
- A Skill does not execute. The Agent reasons over it and invokes typed tools.
- Built-in Skills should be exceptional; the initial distribution should contain only Skills required to operate Maia itself.
- Skill selection, body load, and resource load each emit a context-manifest event.

**R4 extension, not yet implemented:** [coordinator learning](./coordinator-learning.md)
automatically maintains Workspace/Project KBs, memory and non-executable learned
Skills from eligible communications and evidenced results under a confirmed
bounded learning policy. Ordinary eligible publication/reuse needs no per-item
human save. Node, not the generating model, admits exact resource versions; later
workers load them through the same typed loader and manifest. No ambient history
injection, repository or user-authored Skill rewrite (pinned or not), authority
change or automatic cross-Project promotion is implied.

R4 must extend closed Agent eligibility with an explicitly human-admitted learned-
Skill class bound to exact Workspace/Project scopes. Node intersects that grant
with learning policy, access/export grants and its admitted generated-resource
catalog, freezing exact eligible IDs/digests per activation. Workers without the
class cannot index/load those Skills. New class members need no per-Skill edit to
`skills.eligibleRefs`; neither the class grant nor definitions are auto-rewritten.
The baseline Agent schema/allowlist alone must deny this path.

Extend closed provenance with a **policy-admitted generated-resource** variant,
distinct from `reviewed-builtin` and `explicitly-pinned`: exact Workspace/Project
scope, source lineage/digests, generator, content revision/digest, learning-policy
revision, eligibility-class grant and receipt. These are Node runtime resource
records, not configured `.maia` digests unless explicitly exported/admitted there.
The baseline `ResourceProvenanceV1` below is insufficient for this path; do not
silently widen its enums or mislabel generated content as a user pin.

Every Skill and extension resource resolves to a `ResourceProvenanceV1` record
before indexing:

```ts
interface ResourceProvenanceV1 {
  readonly resourceId: string;
  readonly kind: "skill" | "extension" | "instruction" | "supporting-resource";
  readonly source: "builtin" | "user" | "project";
  readonly canonicalLocator: string;
  readonly contentDigest: string;
  readonly manifestDigest: string;
  readonly signerKeyId: string | null;
  readonly trustDecision: "reviewed-builtin" | "explicitly-pinned" | "rejected";
  readonly reviewedAt: string | null;
}
```

Built-ins are release-artifact files covered by the package digest and release
evidence. User and Project resources require an exact configured digest;
signature verification is supported but does not replace explicit admission.
Directory traversal, symlink escape, duplicate canonical ID, mutable remote URL,
digest drift, and unsupported executable content reject the resource. A Skill
is untrusted prose and data. An executable Pi extension runs only in a worker
whose execution profile explicitly admits its digest; managed mode never loads
ambient or unsigned extension code.

### Prompt composition order

The native activation compiler uses this deterministic order:

1. core system prompt;
2. tool names and compact descriptions;
3. Agent limits and model policy;
4. root `AGENTS.md`;
5. active path-scoped `AGENTS.md`, if any;
6. selected Skill bodies and then individually requested Skill resources;
7. bounded runtime projections, each framed as untrusted data: at most one active Goal summary, a hot-task summary, pending interaction/message counts, and exact requested status evidence; R4 additionally permits policy-selected, source-authorized KB/memory projections with recipient/export checks and selected/omitted source reasons in the activation manifest, once its contracts qualify;
8. bounded conversation history;
9. current instruction.

The full task ledger, memory store/raw history, trace, Project catalog, and peer transcript never preload; the model reads them through bounded tools. R4's explicitly admitted bounded KB/memory projection is distinct from bulk loading or ambient Pi-history injection and does not require the optional external memory adapter. Later context cannot grant capabilities or override protocol authority. Security and authorization are enforced by services outside prompt text.

### Context manifest

Every activation produces a redacted, machine-readable manifest:

```json
{
  "schemaVersion": "maia.context-manifest.v1",
  "activationId": "activation_01...",
  "agentSnapshotDigest": "sha256:...",
  "totals": { "bytes": 18240, "estimatedTokens": 4560 },
  "sources": [
    {
      "kind": "core-system",
      "source": "maia://prompts/core/v1",
      "reason": "required-runtime-contract",
      "digest": "sha256:...",
      "bytes": 4380,
      "estimatedTokens": 1095,
      "trust": "system",
      "authorityClass": "authority-contract",
      "contentDisposition": "instruction",
      "pathScope": null,
      "loaderId": "core-prompt-loader-v1",
      "causationId": "activation_01..."
    },
    {
      "kind": "project-instructions",
      "source": "AGENTS.md",
      "reason": "repository-root",
      "digest": "sha256:...",
      "bytes": 2850,
      "estimatedTokens": 713,
      "trust": "untrusted",
      "authorityClass": "none",
      "contentDisposition": "untrusted-instruction",
      "pathScope": ".",
      "loaderId": "project-instruction-loader-v1",
      "causationId": "snapshot_01..."
    }
  ],
  "warnings": []
}
```

The manifest contains digests and measurements, not secret content. `maia context inspect --json` returns it. `maia context lint --json` reports excess size, duplicates, conflicts, undiscoverable Skills, invalid nesting, and unauthorized prompt sources.

### Initial budgets

Budgets are configurable only downward by a Project. Initial release gates:

| Contribution                                 | Warning | Hard failure |
| -------------------------------------------- | ------: | -----------: |
| Root `AGENTS.md`                             |   4 KiB |        8 KiB |
| One nested `AGENTS.md`                       |   2 KiB |        4 KiB |
| One loaded Skill body                        |   6 KiB |       12 KiB |
| All loaded Skill bodies                      |  12 KiB |       24 KiB |
| One dynamic runtime projection               |   2 KiB |        8 KiB |
| All dynamic runtime projections              |   8 KiB |       16 KiB |
| All instructions before conversation history |  24 KiB |       40 KiB |
| Total initial activation before model call   |  48 KiB |       64 KiB |

Nested `AGENTS.md` discovery is disabled by default in v1 and requires an explicit Project setting. When enabled, one nearest file is resolved once for the turn's declared path scope; it never changes mid-tool-call. These byte limits are deterministic validation guards, not claims about exact tokenizer cost. The total activation also must remain below 25% of the selected model context window, leaving explicit reserves for work and output. The manifest reports exact tokenizer counts where an approved tokenizer exists and labelled estimates otherwise. Only Node operator policy may raise a hard limit, through an explicit budget-exception operation and receipt. Release qualification must measure baseline startup tokens and latency and ratchet warning thresholds down when evidence permits.

## Configuration health and maintenance

Maia ships two separate mechanisms so health management does not itself slow every Agent.

### Deterministic Doctor

`MaiaDoctor` is an Effect service, not an Agent and not a Skill. It runs without model tokens and validates:

- config schemas, source precedence, namespaces, and unresolved references;
- duplicate Agent/Skill/Routine IDs across built-in, user, and Project scopes;
- root/nested `AGENTS.md` size, scope, exact normalized duplicate fingerprints, and invalid source graphs;
- Skill metadata/body/resource budgets and unused or always-preloaded Skills;
- Agent tool/Skill/peer grants and structural limits;
- Routine targets, schedules, overlap, and wake policy;
- context-manifest budgets and unexplained prompt sources;
- operation/CLI/tool schema overlap through the contract registry;
- trace/evaluation configuration, retention, redaction, and missing coverage.

Hard safety/schema failures block activation. Performance and maintainability findings are advisory. Doctor runs automatically on config resolution and can be invoked through `maia doctor`.

Doctor never performs semantic similarity or “likely conflict” judgment. Those are explicitly model-based Maintenance advisories. Every Doctor diagnostic has a stable code and deterministic fingerprint, severity, `blockActivation`, exact evidence references, configuration snapshot digest, and remediation category. Re-running Doctor over the same snapshot must produce byte-equivalent sorted diagnostics.

### Maintenance Agent

Maia also ships one inspectable `builtin:maintenance` Agent definition and two minimal Skills:

- `builtin:configuration-health` for interpreting Doctor/context findings;
- `builtin:trace-evaluation` for analysing redacted trace/eval results.

Their bodies are loaded only inside a Maintenance Agent activation. They are never appended to ordinary Agent contexts. The Maintenance Agent can propose configuration patches, deduplication, Skill consolidation, tighter budgets, or evaluation improvements.

Modes:

| Mode        | Behavior                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `off`       | deterministic activation-blocking checks still run; no advisory maintenance Agent                                            |
| `advisory`  | default; run on demand/config change and emit proposals only                                                                 |
| `auto-safe` | opt-in; may apply an allowlisted derived Node-state repair after preview/CAS/receipt; source/config changes remain proposals |

The Maintenance Agent cannot automatically rewrite `AGENTS.md`, existing repository/user-authored Skills, Agent/Routine definitions, evaluation rubrics, or versioned Project/user configuration. A model may misunderstand intent or oscillate between configurations. `auto-safe` is limited to registered actions such as rebuilding a derived index, expiring a cache/export under retention policy, or clearing a stale lock after lease proof. Each action declares typed input, mechanical pre/postconditions, inverse/rollback where possible, preview digest, CAS target, and receipt. R4's separately admitted scoped learned-resource authoring is owned by the [coordinator learning contract](./coordinator-learning.md), not this configuration-repair mode; it cannot rewrite those inputs or approve its own policy.

Maintenance Skill consolidation is proposal-only, including for learned Skills;
it cannot borrow the coordinator's learning policy to rewrite resources.

The built-in Maintenance Agent uses the descriptive `maintenance` role. Node first runs Doctor on every resolved-config change. It starts a bounded Maintenance Agent Session only when actionable advisory findings exist, after a debounce window, and according to the configured mode/budget. A visible built-in maintenance Routine may also evaluate recent traces on a bounded schedule. There is no continuously running model loop and ordinary Agent Sessions pay no maintenance-context cost.

### Replacement without merge collisions

The built-in Maintenance Agent and Skills are defaults, not hidden prompt injections. A user may select an exact replacement:

```jsonc
{
  "maintenance": {
    "mode": "auto-safe",
    "agentRef": "user:maintenance",
    "skillRefs": ["user:configuration-health", "user:trace-evaluation"],
  },
}
```

Replacement is whole-reference selection, not deep merging. IDs are namespaced (`builtin:`, `user:`, `project:`), so a Project file cannot silently shadow a user or built-in definition. Core protocol authority, Doctor hard checks, secret redaction, budgets, and receipt requirements cannot be overridden by a custom maintenance Agent.

Maintenance proposal lifecycle is `draft -> proposed -> accepted|rejected|superseded`; an accepted registered safe action proceeds `applying -> applied|failed`. Proposals bind creator Session, config snapshot, evidence/evaluation digests, target revision, and expiry. A new config snapshot supersedes them. The creator/evaluator can never approve or apply its own authority, rubric, policy, or configuration changes.

### Config resolution ownership

Maia Node owns the resolved configuration snapshot for managed Sessions and exposes `config get/explain/sources` plus Doctor results. Resolution order is:

1. immutable Maia safety/default contract;
2. Node operator policy;
3. admitted user preferences and explicitly referenced user resources from `~/.maia/`;
4. Project configuration and resources;
5. exact activation overrides.

Later layers may narrow authority and choose among allowed Connections/models; they cannot broaden operator limits. Definitions do not deep-merge. A reference resolves to one exact namespaced resource and digest.

User resources may live under `~/.maia/agents/` and `~/.maia/skills/`, but Node indexes metadata only. Nothing from the user scope enters a Project Agent context without an explicit reference. `~/.maia/projects.jsonc` is Swarm locator input and is never Agent context. Local mode uses the same resolver with an in-process layer and emits the same snapshot/Doctor result shapes.

### Resolved configuration snapshot

Managed admission freezes one immutable snapshot:

```ts
interface ResolvedConfigSnapshotV1 {
  readonly schemaVersion: "maia.resolved-config.v1";
  readonly snapshotId: string;
  readonly digest: string;
  readonly sources: ReadonlyArray<{
    readonly scope: "builtin" | "node" | "user" | "project" | "activation";
    readonly canonicalPath: string | null;
    readonly digest: string;
    readonly loadedAt: string;
    readonly permissionCheck: "passed";
  }>;
  readonly resources: ReadonlyArray<{
    readonly namespace: "builtin" | "user" | "project";
    readonly kind: "agent" | "skill" | "routine" | "eval";
    readonly id: string;
    readonly revision: number;
    readonly digest: string;
  }>;
  readonly fieldDecisions: ReadonlyArray<{
    readonly jsonPointer: string;
    readonly winnerSourceDigest: string;
    readonly decision: "selected" | "narrowed" | "rejected-broadening";
  }>;
}
```

Merge policy is typed rather than generic: scalar preferences select the highest allowed layer; resource definitions resolve as one exact reference; permission/capability sets intersect; limits take the strictest value; secrets remain references. A live or queued Session never changes snapshot. A later config change creates another snapshot and invalidates stale maintenance proposals. `config explain` redacts values according to schema classification, not caller choice.

## Agent activation

```ts
interface AgentActivationV1 {
  readonly schemaVersion: "maia.agent-activation.v1";
  readonly activationId: string;
  readonly attemptId: string;
  readonly agentSessionId: string;
  readonly actorId: string;
  readonly projectSnapshotId: string;
  readonly projectSnapshotRevision: number;
  readonly policyRevision: number;
  readonly expectedRevision: number;
  readonly agentSnapshotDigest: string;
  readonly providerConnectionId: string;
  readonly providerCapabilityEvidenceDigest: string;
  readonly modelId: string;
  readonly workspace: {
    readonly projectId: string;
    readonly root: string;
    readonly writableRoots: ReadonlyArray<string>;
  };
  readonly tools: ReadonlyArray<ResolvedToolGrant>;
  readonly executionProfile: ResolvedExecutionProfile | null;
  readonly peerPolicy: ResolvedPeerPolicy;
  readonly contextManifest: ContextManifestV1;
  readonly history: ReadonlyArray<RedactedHistoryItem>;
  readonly instruction: string;
  readonly wakeCause:
    | { readonly type: "human"; readonly messageId: string }
    | { readonly type: "peer"; readonly messageId: string }
    | { readonly type: "routine"; readonly tickId: string }
    | { readonly type: "recovery"; readonly priorAttemptId: string };
  readonly reservationId: string;
  readonly assignmentEpoch: number;
  readonly workerProtocolVersion: "maia.worker/v1";
  readonly idempotencyKey: string;
  readonly deadline: string | null;
}
```

`ResolvedToolGrant`, `ResolvedExecutionProfile`, `ResolvedPeerPolicy`,
`ContextManifestV1`, and `RedactedHistoryItem` are closed Protocol schemas, not
implementation-local TypeScript types. The activation is canonical JSON and its
digest is recorded on the attempt, worker handshake, terminal event, and
receipt. Retries create a new attempt and assignment epoch while preserving the
activation and command lineage.

The activation references one provider Connection but contains only a
single-activation credential envelope delivered through the inherited private
worker channel. Credentials never appear in the manifest, transcript, prompt,
event, log, or receipt. The exact worker framing and lifecycle are normative in
[Maia normative contracts](../reference/contracts.md#worker-protocol).

`process` is absent by default. A grant requires an enforceable `ResolvedExecutionProfile` with exact workspace mounts, read/write modes, environment allowlist, secret-injection policy, network policy, executable/argv policy, process-tree limits, sandbox identity, and cleanup proof. Pi is not a sandbox. If Node cannot enforce the selected profile, activation fails. Unsandboxed local execution is a visibly privileged operator-only mode and cannot be selected by Project files, Skills, or prompts.

## Agent interface separation

Maia Agent exposes three deliberately separate interfaces. “CLI command”, “interactive command”, and “tool” are not synonyms.

| Interface           | Caller                                         | Entry syntax                      | Parser/executor                                                 | Visible to the model                                              |
| ------------------- | ---------------------------------------------- | --------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------- |
| Agent CLI           | human or process in the operating-system shell | `maia agent ...` and launch flags | CLI parser, then local kernel or Node client                    | only the resulting instruction and resolved activation snapshot   |
| interactive command | human attached to an Agent process             | `/command ...`                    | in-process command registry; may project one protocol operation | no, unless the command deliberately creates a normal user message |
| internal model tool | LLM during an activation                       | typed JSON tool call              | Pi tool adapter mapped to one Maia operation                    | yes, as an eligible registered tool schema                        |

The same protocol operation may have a CLI projection, an interactive-command projection, and a model-tool projection. That does not make the surfaces interchangeable: each has its own caller, grammar, authorization entrypoint, rendering, and availability policy.

### 1. Agent CLI: operating-system process surface

The Agent CLI is invoked from a shell. It launches one local Maia Agent or asks Node to manage durable Agent Sessions. Its inputs are arguments, flags, stdin, environment-owned configuration references, and authenticated transport state.

```text
maia agent [run] [launch flags] [-- <prompt>]
maia agent list|show|validate ...
maia session start|list|show|attach|send|wait|events|stop|archive ...
```

The boundaries are:

- `maia agent [run]` launches the local, non-durable Agent process;
- `maia agent list`, `show`, and `validate` inspect versioned Agent definitions;
- `maia session ...` controls durable running Agent instances through Maia Node;
- `maia session attach <agent-session-id>` opens a human renderer on one durable Session; `/detach` or terminal EOF closes only that client attachment;
- flags such as `--model`, `--workspace`, `--tools`, `--json`, and `--jsonl` configure or narrow that invocation only;
- flags are never registered as LLM tools and are never pasted into the model prompt;
- the CLI may render human text, one JSON envelope, or a JSONL stream, but automation reads only the structured form.

The complete launch grammar, global flags, exit codes, envelopes, and management commands are normative in [CLI and tool reference](../reference/cli.md#maia-agent-surface-reference).

#### Client attachment and detachment

Attachment is a client relationship, not an Agent Session lifecycle state:

```text
durable Agent Session: running | idle | waiting | blocked | terminal
                               ^
                               |
                  zero or more client attachments
```

`maia session attach` authenticates the client, reads one exact Session snapshot, subscribes after an event cursor, and opens the interactive renderer. Node returns an ephemeral `attachmentId`, granted modes (`view` and optionally `send`), the starting event cursor, and an expiry/heartbeat policy. Reconnect creates a new attachment and resumes from the last acknowledged cursor; it never creates another Agent Session.

`/detach` closes the current renderer, releases its subscription, and returns to the shell. Transport loss or terminal EOF has the same bounded cleanup behavior. Detachment does **not** stop, pause, archive, cancel, reparent, or otherwise mutate the Agent Session. A durable Session continues headless according to its lifecycle, worker lease, Routine, and Node policy. Stopping work requires the distinct `session.stop` operation.

V1 has no standalone `maia session detach <id>` command: an attachment is owned by the connected client that created it, while automation uses `session show`, `session events`, and cursors instead of an interactive renderer. An operator-only future command for revoking a stale attachment would target an exact `attachmentId`, never the Session itself.

This client detachment is unrelated to child detachment. `detach-to-project` changes a parent/child Session relation under Swarm policy and therefore requires revisions, authorization, events, and a receipt; it is not exposed as `/detach`.

### 2. Interactive commands: human-only in-session surface

Interactive commands begin with `/` and are accepted only while a human is attached to an Agent process. They are parsed before normal chat input. A command is therefore not sent to the LLM as prose and cannot be invented or invoked by the LLM.

| Command family                                                   | Purpose                                              | Execution disposition                                          |
| ---------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------- |
| `/help`, `/tools`, `/copy`, `/new`, `/detach`, `/quit`           | local process/UI control                             | local command registry; no model tool call                     |
| `/status`, `/session`, `/model`, `/thinking`                     | inspect or narrow the current activation             | local projection or registered read operation                  |
| `/login`, `/logout`, `/connection`                               | authenticated Connection management                  | Providers/Node operation; secrets never enter the conversation |
| `/context`, `/skills`, `/skill`, `/compact`, `/reload`           | inspect or prepare exact context                     | context/Skill operation; no ambient prompt injection           |
| `/task`, `/goal`, `/process`, `/agent`, `/interaction`, `/inbox` | human control of Agent capabilities                  | explicit operation with normal CAS/idempotency/receipt policy  |
| `/mcp`, `/memory`, `/doctor`, `/trace`, `/export`, `/interrupt`  | adapter, maintenance, evidence, or lifecycle control | explicit authorized operation                                  |

Interactive commands may expose a human-friendly form of an operation also reachable through a model tool—for example `/goal show` and `goal` action `show`. The command parser still creates its own normalized input and actor-bound request. It never fabricates a model tool call or borrow the model's authority. Exact command names, arguments, JSON outputs, and local-versus-operation classification are normative in [Interactive user commands](../reference/cli.md#interactive-user-commands-human-only).

`/detach` is registered only in a managed attached renderer. It is absent from a standalone local `maia agent` process because exiting that process disposes the local non-durable Session.

### 3. Internal model tools: LLM-only surface

Internal tools are JSON Schemas registered in the model request for one exact activation. Only the LLM may call them. A human cannot invoke a tool by typing its raw JSON; they use an interactive command or the outer CLI instead.

Tool registration follows this sequence:

```text
resolved Agent tool grants
  -> Project/operator narrowing
  -> adapter and execution-profile availability
  -> exact operation authorization
  -> stable tool schema set in the context-manifest digest
  -> Pi model request
```

Project text, `AGENTS.md`, Skills, prompts, and tool output cannot add a tool or broaden its grant. A tool that is unavailable or unauthorized is omitted from the model request rather than described as callable.

#### Internal model-tool inventory

The target first-party inventory is explicit:

| Class               | Tools                                      | Availability                                                     |
| ------------------- | ------------------------------------------ | ---------------------------------------------------------------- |
| workspace reads     | `read`, `grep`, `find`, `ls`               | core, constrained to exact workspace grants                      |
| workspace mutations | `write`, `edit`                            | grant-dependent consequential operations                         |
| execution           | `shell`, `process`                         | absent without an enforceable execution profile                  |
| Session work        | `task`, `goal`                             | core Session-local state; mutations use revisions/idempotency    |
| collaboration       | `agent`, `interaction`                     | granted by peer/human-interaction policy                         |
| context             | `context`, `skill`                         | metadata/core; Skill bodies load only by exact eligible ID       |
| external reads      | `web_search`, `web_fetch`, `mcp`, `memory` | optional adapter grants, absent by default                       |
| maintenance         | `maintenance`                              | Maintenance Agent only; read/propose, never apply source patches |

The current repository has an observed narrower implementation: the official Pi built-ins `read`, `bash`, `edit`, `write`, `grep`, `find`, and `ls`, plus Maia `task`, `goal`, and `process`. `bash` is replaced by the target bounded `shell` contract. Current ad-hoc Pi `details` objects are implementation facts, not stable public schemas; target wrappers normalize every result through `maia.tool-result.v1`.

Every tool action maps to exactly one registry operation. There is no direct local mutation escape hatch: local mode uses an in-process implementation of the same authorization, revision, idempotency, result, and local receipt contracts. A consequential operation follows preview and authenticated confirmation when its risk policy requires them.

The Pi boundary wraps canonical `data` in content blocks for model consumption; `details` contains the discriminated Maia result. The complete 19-tool and 57-action registry—including inputs, outputs, JSON examples, error sets, risk, authority, event, receipt, and availability—is normative in [Model-tool catalogue](../reference/cli.md#model-tool-catalogue-llm-only).

## Capability plan

The existing harness capabilities map to Maia-owned domains, while their Agent-facing tools and commands are implemented through Pi's extension API:

| Capability                                 | Target behavior and owner                                                                                                         |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| A2A                                        | external interoperability adapter owned by Node; internal Agents use Maia operations                                              |
| directory/workspace changes                | exact Project/workspace operations; no model-owned process `cd` state                                                             |
| multiple provider accounts                 | named Connections with independent secret storage and explicit selection                                                          |
| configuration inventory/explain            | `config list/get/explain/sources` plus deterministic Doctor                                                                       |
| context compaction, usage, and restoration | bounded Agent context compiler over Node-owned history and manifest                                                               |
| cron and looping work                      | durable Routines with manual/cron triggers and exact start/wake semantics                                                         |
| Cursor jobs                                | external Cursor Cloud Agent Session adapter through Swarm                                                                         |
| long-running commands and daemons          | bounded process tools for an activation; durable service supervision in Node                                                      |
| events and interactions                    | ordered Node events, questions, messages, receipts, and cursors                                                                   |
| web search/fetch                           | optional bounded `web_search` and `web_fetch` adapters                                                                            |
| Session work items                         | versioned `task` tool scoped to one Agent Session; never Swarm scheduling truth                                                   |
| goals                                      | one versioned `goal` aggregate scoped to one Agent Session                                                                        |
| MCP                                        | optional allowlisted tool/context transport, never ownership truth                                                                |
| memory                                     | optional explicit read adapter; R4 uses Node-owned context records and bounded admitted projections, never ambient bulk injection |
| prompt enhancement/routing                 | optional client helper; never required for the Agent kernel                                                                       |
| prompt conformance                         | Doctor/context manifest checks and contract tests                                                                                 |
| notebook/RLM compute                       | deferred until a real sandbox, budget, and authority boundary exists                                                              |
| Pi RPC sessions                            | replaced by the versioned managed Pi SDK worker protocol                                                                          |
| safety interception                        | typed `ToolAuthorization` and protocol policy outside prompts                                                                     |
| repository find/grep                       | direct bounded `find` and `grep` tools matching the Pi SDK vocabulary                                                             |
| scratch paths and titles                   | exact workspace activation plus optional Node metadata                                                                            |
| linked sessions and child agents           | normal Agent Sessions with parent/peer relations and one `agent` router                                                           |
| plan gates and task ledgers                | Session-local `task`/`goal` records plus protocol previews and approvals; no scheduling graph DSL                                 |
| telemetry and evaluation                   | Node-owned redacted JSONL traces plus evaluator-only rubrics                                                                      |
| provider request policy                    | Model Provider adapter policy, including optional Vercel payload policy                                                           |
| terminal UI/dashboard                      | native Pi `InteractiveMode` locally; narrow Pi TUI adapter for durable attachment                                                 |
| Factory/Fleet/Workflow behaviors           | coordinator Agents, Routines, Session trees, messages, and Swarm-private capacity; no graph DSL                                   |

This table is the implementation checklist. Built-ins and third-party additions use Pi's native extension contract for tools, slash commands, flags, and lifecycle hooks. Maia may constrain resource discovery and authority at its configuration boundary, but it does not maintain a second compatibility extension API. Source behavior that is replaced or rejected is maintained in the [reference migration inventory](../reference/cli.md#agent-codex-and-pi-config-capability-disposition), not in a separate parity document.

### External context and tool adapters

R4's planned library, memory and learned-Skill records belong respectively to
Node artifact/library, context and generated-resource owners. The optional
`memory.*` adapter can project those same records with granted scope; it is not
learning write authority and is not required for R4 public CLI/API/SDK access or
bounded activation projections. Its existing Project-only schema must be extended
explicitly before Workspace reads; never create a shadow adapter-owned memory
store or implicitly widen a grant. Disabling learning leaves authorized reads of
the same records available unless retrieval is separately revoked.

Web, MCP, and memory adapters are absent by default. Their configuration is
resolved outside the Agent prompt into an admitted `ExternalAdapterGrantV1`:

```ts
interface ExternalAdapterGrantV1 {
  readonly adapterId: string;
  readonly kind: "web" | "mcp" | "memory";
  readonly revision: number;
  readonly ownerActorId: string;
  readonly projectId: string;
  readonly operationIds: ReadonlyArray<string>;
  readonly schemaDigest: string;
  readonly riskPolicyDigest: string;
  readonly dataClasses: ReadonlyArray<string>;
  readonly networkAllowlist: ReadonlyArray<string>;
  readonly maxRequestBytes: number;
  readonly maxResponseBytes: number;
  readonly timeoutMs: number;
  readonly expiresAt: string | null;
}
```

An MCP registry entry additionally pins server identity, transport, tool-name
allowlist, each tool schema digest, authentication secret reference, upstream
idempotency support, mutation classification, and response redaction policy.
Schema or server revision drift removes the tool until re-admission. OAuth and
API secrets remain in `SecretStore`; neither prompts nor tool arguments may
contain credential locators.

`web_fetch` rejects non-HTTP(S) URLs, credentials in URLs, loopback, link-local,
private, metadata, and disallowed resolved addresses before and after every DNS
resolution and redirect. It enforces host allowlists, response type/size/time
limits, and DNS rebinding protection. Memory reads require exact actor and
owner scope, classification access, provenance, retention state, and bounded
content. Project brains cannot use grants to discover siblings; Workspace brains
cannot discover other Workspaces. Parent-admitted shared resources are projected
without unauthorized source titles/IDs, not retrieved through a lateral lookup. All
returned material is framed as untrusted data and cannot authorize a follow-up
operation.

## One peer-agent interface

```text
agent action=start    -> session.start
agent action=list     -> session.list
agent action=inspect  -> session.show
agent action=send     -> session.send
agent action=wait     -> session.wait
agent action=stop     -> session.stop
```

Recursive same-Project delegation is allowed only within structural limits:
maximum depth, live children, total Sessions, tokens/cost, wall time, execution
workspace scope, allowed Agent IDs, output size, cancellation propagation and
Routine-creation permission. Delegation narrows authority; cross-owner mediation
is a distinct bound request, never another Project added to the child grant.

## Effect service boundaries

The kernel should compose small services with `Layer`, `Scope`, typed errors, interruption, and explicit ownership:

- `AgentDefinitionResolver`
- `ProjectInstructionResolver`
- `SkillIndex` and `SkillLoader`
- `ContextCompiler` and `ContextAuditor`
- `ToolRegistry` and `ToolAuthorization`
- `ModelProviderAdapter`
- `PeerAgentPort`
- `PiSessionAdapter`
- `AgentEventSink`

Pi SDK and native process/filesystem APIs are wrapped at the smallest boundary. No second Promise-based orchestration framework is introduced.

## State and transcript boundary

Maia Node's SQLite state is authoritative for managed lifecycle. Detailed transcript evidence is append-only, bounded, redacted, and recoverable. It must exclude credentials, authorization headers, environment dumps, hidden reasoning, and raw audio. Large results become artifact references. Local mode may render or explicitly export an allowed transcript, but it does not create Node-owned durable truth.

Every managed Agent Session is streamable through Node automatically. The Pi
worker reports authoritative turn/tool/final-message transitions through its
existing fenced control protocol and offers text deltas, progress, and debug
records as bounded diagnostic batches. It never owns a client socket or emits
once per viewer. Diagnostic pressure may coalesce deltas and records an explicit
gap, while the final message, tool/effect outcome, usage, and terminal state
remain durable and replayable.

## Repository implementation map

Use existing packages; do not create another framework/package until two real consumers require it.

| Concern                      | Target location                                                                                                                  | Notes                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| operation schemas and policy | `packages/protocol/src/agent/`, existing `session/`, new `routine/`, `doctor/`, `trace/`, `evaluation/`, `connection/`, `swarm/` | one registry exported from `index.ts`; migrate existing candidate contracts explicitly |
| Agent kernel                 | `packages/agent/src/kernel/`                                                                                                     | Effect services and Layer composition only                                             |
| prompt/context               | `packages/agent/src/context/`                                                                                                    | resolver/compiler/auditor; no Node persistence                                         |
| native tools                 | `packages/agent/src/tools/`                                                                                                      | projections generated/checked against protocol operation registry                      |
| managed worker               | existing `packages/agent/src/managed-worker/`                                                                                    | version the NDJSON protocol; remove legacy adapter only after cutover proof            |
| durable services             | `services/node/src/agent-session/`, `routine/`, `swarm/`, `doctor/`, `trace/`, `evaluation/`, `connection/`                      | application, repository, projector, and adapter layers                                 |
| SDK                          | `packages/sdk/src/agent.ts`, `session.ts`, `routine.ts`, `swarm.ts`, `connection.ts`, `trace.ts`                                 | generated or schema-checked request/result types                                       |
| CLI                          | `apps/cli/src/<family>/` and `command-line/help.ts`                                                                              | reference client; JSON from canonical envelope                                         |
| migrations                   | existing Node database migration mechanism                                                                                       | numbered, forward-only, backup/cutover markers                                         |
| tests                        | colocated `*.test.ts` plus Node integration/performance suites                                                                   | deterministic clock/ID/provider/process/filesystem layers                              |

Existing `services/node/src/harness/pi-managed/` is the active session boundary for the official Pi worker. Node persists the exact provider tuple before launch, reuses it on recovery, and binds private hard-containment launches to a self-contained worker bundle with a verified packaged closure. The packaged Windows Job Object host is the production hard-containment path; other hosts fail closed. The durable compatibility profile remains `pi-rpc` during cutover and does not select the implementation. `services/node/src/harness/pi-rpc/` remains only for transitional probe/integration control; the legacy adapter is no longer composed for sessions.

Each vertical slice changes protocol, SDK, CLI, Node, worker/adapters, docs, and contract tests together. A slice that cannot identify all affected registry surfaces is not ready to start.

## Delivery plan

### Slice 0: contracts and budgets

- Freeze public vocabulary and operation IDs.
- Define activation, context manifest, tool-result, event, and receipt schemas.
- Define `AGENTS.md` discovery, Skill metadata, budgets, and lint diagnostics.
- Record migration from existing `run.*` records without silently changing stored meaning.

### Slice 1: one local Agent Session

- Construct one Pi SDK session from an exact activation.
- Resolve one model Connection, core tools, root `AGENTS.md`, and current instruction.
- Stream normalized events and dispose cleanly.
- Implement `maia agent`, `maia context inspect`, and `maia context lint`.

### Slice 2: one durable Agent Session

- Route the same activation through the existing managed worker boundary.
- Persist lifecycle, ordered events, transcript projections, and terminal receipt.
- Recover after Node/worker restart without replaying completed model effects.

### Slice 3: progressive Skills and scoped instructions

- Add bounded Skill metadata indexing and explicit body/resource loading.
- Add path-triggered nearest nested `AGENTS.md` loading.
- Add collision, duplication, provenance, and budget tests.

### Slice 4: complete tool contract

- Register target built-ins from the protocol operation registry.
- Add risk, preview, confirmation, idempotency, and receipt enforcement.
- Qualify filesystem/process containment and bounded output behavior.

### Slice 5: peer Agent Sessions

- Add the single `agent` action router and local supervisor implementation.
- Add managed Node/Swarm implementation with parent linkage and limits.
- Verify recursive cancellation, budgets, isolation, and result delivery.

### Slice 6: new CLI/TUI

- Keep local `maia agent` on Pi SDK `InteractiveMode` and build the durable
  attachment renderer over the pinned Pi TUI primitives behind a narrow adapter.
- Support detach, reconnect, interrupt, event cursor recovery, and compact tool rendering.
- Do not port `pi-terminal-ui`.

### Slice 7: release qualification

- Verify formatting, types, unit/contract/integration tests, generated contracts, packed artifacts, clean-host startup, restart recovery, prompt/token budgets, and security failure paths.
- Keep managed Pi as the only Session activation path; retained Pi RPC code is limited to separately registered probe and authorization boundaries.

## Acceptance gates

- A useful local Agent runs with no Node and no ambient Pi files.
- The same activation runs durably through Node without changing domain semantics.
- Startup loads no Skill body and no nested instruction file unless needed.
- Context inspection accounts for every loaded source, byte, token estimate, reason, digest, and trust class.
- Context lint fails closed on hard budgets and conflicting instructions.
- Every tool/command maps to one non-overlapping operation owner and one JSON contract.
- Child Agents are normal Agent Sessions and cannot broaden authority.
- The basic TUI owns no durable state, orchestration, authorization, or telemetry truth.
- No Factory, Fleet, Workflow, Task-graph, or Subagent runtime is required.

## Pi SDK terminal surfaces

Local `maia agent` keeps standalone Pi's interactive TUI so extension commands, shortcuts, renderers, and UI hooks behave natively. Durable `maia session attach` is a narrower renderer over Node-owned state. Neither terminal surface is the product control plane; voice and replaceable mobile/desktop projections use the same Node APIs.

V1 deliberately uses the pinned official Pi SDK family already used by the
harness:

- local `maia agent` uses `InteractiveMode` from
  `@earendil-works/pi-coding-agent`;
- durable `maia session attach` uses a `PiTuiRenderer` adapter over
  [`@earendil-works/pi-tui`](https://github.com/earendil-works/pi/blob/main/packages/tui/README.md),
  pinned to the exact Pi SDK version;
- the direct TUI dependency is isolated to `apps/cli`; Agent, Node, SDK, and
  Protocol never import it;
- the adapter is replaceable because the current package is deprecated; package
  replacement changes rendering only and must pass the same renderer contract.

This is an approved target dependency boundary, not an implementation claim.
The dependency is added only in the TUI vertical slice and must not be imported
transitively through an undeclared package.

### Screen contract

The default screen has four bounded regions:

```text
Session <id>  Project <id>  state/turn/attempt  model  tokens/cost  evidence
----------------------------------------------------------------------------
causal timeline: messages, assistant deltas, tools, interactions, receipts
----------------------------------------------------------------------------
current activity: queue/worker/tool/effect/waiting reason and elapsed time
----------------------------------------------------------------------------
> input or /command                                      connection/health
```

There are no rooms, panels, graph editor, workflow builder, terminal emulator,
file browser, fleet dashboard, or configuration studio. Tool results collapse
to status, duration, bounded preview, and artifact/receipt IDs. The user can
expand one item without loading unbounded history.

The header makes evidence coverage visible. `evidence=live` means the Session
timeline is current through the displayed watermark. `evidence=lagging` shows
the record lag and keeps interaction available only if Node policy permits.
`evidence=blocked` makes the renderer read-only and displays the exact health
diagnostic.

### Input and keys

| Input                         | Behavior                                                           |
| ----------------------------- | ------------------------------------------------------------------ |
| normal text + Enter           | `session.send` with behavior `reply` and current expected revision |
| `/detach` or `Ctrl-D`         | close this attachment and return to the shell                      |
| `/interrupt`                  | preview and apply `session.interrupt` for the current activation   |
| `/status`                     | show exact Session/activation/attempt/evidence snapshot            |
| `/trace`                      | toggle the bounded causal metadata view                            |
| `/tools`                      | list eligible tool schemas and current grants                      |
| `/help`                       | show only commands available in this attachment mode               |
| `Ctrl-C`                      | cancel current input; twice within two seconds requests interrupt  |
| terminal close/transport loss | expire attachment; never stop or mutate the durable Session        |

Model or Connection changes apply to a future activation through a registered
operation. They are never local renderer state. Consequential operations still
use the normal preview and trusted confirmation ceremony outside model output.

### Renderer protocol

The renderer calls `session.attachment.open` with requested mode, last
acknowledged event cursor, terminal dimensions, client Session ID, and renderer
version. Node returns an attachment ID, granted modes, Session snapshot,
snapshot watermark, event stream descriptor, heartbeat interval of five
seconds, expiry after three missed heartbeats, and maximum input/event sizes.

The renderer acknowledges the highest completely rendered owner sequence every
two seconds or 64 events. It keeps at most 256 events or 2 MiB in memory. On
overflow or cursor reset it discards the local projection and requests a fresh
snapshot. Reconnect never creates or resumes a Pi-owned session; it opens a new
client attachment to the same Maia Session.

Output sanitation strips terminal control sequences from model/tool/provider
content before rendering. Only renderer-owned ANSI sequences are emitted.
Clipboard, OSC links, image protocols, mouse capture, and arbitrary terminal
escape passthrough are disabled in v1.

### TUI acceptance tests

- attach during `idle`, `running`, `waiting`, `blocked`, and terminal states;
- observe every turn boundary, tool/effect lifecycle, attempt change, receipt,
  and evidence watermark without duplicate rendering;
- send, detach, reconnect from cursor, force cursor reset, and slow-consumer
  disconnect;
- lose terminal, network, worker, and Node independently without stopping the
  Session or inventing state;
- sanitize hostile ANSI/OSC content and enforce input/output bounds;
- prove that local `InteractiveMode` and durable `PiTuiRenderer` project the same
  normalized Agent events for the shared fixture corpus.
