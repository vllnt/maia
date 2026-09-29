# Coordinator learning: knowledge, memory and reusable Skills

> **Status:** R4 delivery contract, not implemented or runtime-qualified. This
> specifies automatic learning from normal work, not a manual-only library.
> It adds no dependency, provider call, live migration or execution permission.

## User outcome

A Project coordinator learns how this Project works from submitted requests,
corrections, decisions and evidenced worker results. It automatically maintains
useful knowledge, memory and reusable procedures, then equips future workers
with the relevant parts. The user should not have to say "save this" or author a
Skill after every successful task. A Workspace coordinator does the same for
explicitly Workspace-scoped work and shared conventions.

For example, after a user explains the Website release checklist and corrects
its ordering, the coordinator records the decision and maintains a release Skill.
A later Website worker selects that Skill without the user re-explaining it.
That teaches the worker the process; it does not authorize a deploy. Sharing the
process with a sibling Project is a distinct scope change, not a consequence of
both Projects appearing under the same Workspace.

This is persistent context and procedure authoring, not model-weight training.
Automatic learning uses the same scoped LLM + Jev coordinator path as other
automation; its central context selection follows the
[Node context contract](../maia-node/architecture.md#session-context-graphs-and-linked-journal-views).
With coordinators disabled or required AI dependencies unavailable, manual public
CLI/API/SDK knowledge operations remain available and no hidden learning model runs.

## Official references and what they establish

The following official pages were inspected for this specification. Product
availability and rollout details can change; none qualifies Maia behavior.

| Reference                                                                                                      | Observed behavior                                                                                                                                              | Maia requirement                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Cursor Projects](https://cursor.com/docs/agent/projects), especially Shared context                           | A coordinator delegates work; agents add research, artifacts, codebase learnings and working preferences to shared Project context available to future agents. | Accumulate and reuse context across workers without repeatedly onboarding them. Maia Node remains the authority; do not copy Cursor's cloud/file-sync topology. |
| [Claude Projects redesigned](https://claude.com/blog/projects-redesigned), especially Context builds over time | Threads add to and draw from shared memory; a library collects user files and generated artifacts.                                                             | Separate accumulated decisions/preferences from source documents and outputs, while making both available to later work.                                        |
| [Claude Code memory](https://code.claude.com/docs/en/memory)                                                   | Auto memory records corrections and preferences without manual note-writing; memory is context, not enforced configuration.                                    | Automatic learning must not become an authorization or configuration channel.                                                                                   |
| [Cursor Agent Skills](https://cursor.com/docs/skills)                                                          | Skills package procedures; the agent chooses relevant Skills and loads resources progressively.                                                                | Select admitted Skills by exact identity and load only relevant, bounded content.                                                                               |
| [Claude Skills tutorial](https://claude.com/resources/tutorials/teach-claude-your-way-of-working-using-skills) | Proven approaches can be packaged as Skills and applied automatically in later matching work.                                                                  | Maia must also author and revise scoped learned Skills from communication and evidenced work, under the learning policy below.                                  |

These sources establish shared learning, auto memory and automatic Skill use.
They do **not** establish that every product automatically authors a Skill from
every conversation. Automatic scoped Skill authoring is an explicit Maia user
requirement, not an inferred upstream feature-parity claim. Maia also does not
adopt globally visible Skills or ambient home-directory discovery by analogy.

## Three outputs, one source of truth

| Output                   | Purpose                                                                                              | Example                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Knowledge base / library | Versioned source material, explanations and useful artifacts, with provenance.                       | A service map, a brief, an evidenced report and the documents it cites. |
| Memory                   | Compact decisions, preferences, corrections and context needed later.                                | "Release moved to Friday," with the originating user message and scope. |
| Skill                    | A reusable procedure with applicability, steps, supporting references and verification expectations. | "Website release preparation," including the corrected checklist.       |

Use existing Node ownership boundaries, not three competing stores or an
independent learning backend:

- KB sources and outputs belong to Node artifacts/library records.
- Memory belongs to Node context records, extended for exact Workspace as well
  as Project scope, with source lineage and retention.
- Learned Skills belong to Node's generated-resource records and admission path.
- Session events supply source references, not a second copy of the memory store.

The optional Agent `memory.*` adapter is only an authorized read projection, not
learning write authority or an R4 prerequisite. Do not require enabling that
external-adapter grant to admit learning or expose the same Node records through
public CLI/API/SDK. If configured to expose these records, the adapter must read
the same canonical versions and grants; extend its closed scope schema before
exposing Workspace reads, not a hidden second store or silently widened v1 input.

Node owns canonical records, access checks, revisions, events and receipts.
Desktop only renders these records through the SDK. The master VPS retains them
when workers exit or the laptop disconnects; remote hosts receive only exact
authorized context, not a copy of the whole knowledge base.

Every derived item records exact Workspace/Project and source Session/turn or
artifact identifiers, source revisions/digests, author/deriving worker,
provenance chain, inferred versus user-stated status, evidence, content revision,
learning-policy revision, visibility/export restrictions, retention and receipt.
Confidence never converts an inference into a user decision. A generated claim
cannot corroborate itself by being copied into another thread or document.

## Scope and admission

- **Project:** learn from eligible submitted Project/coordinator/worker exchanges
  and results. No sibling Project discovery, history, source titles or memory
  lookup, even within the same Workspace. Project-specific processes stay private
  to permitted readers; human portfolio grants are not the coordinator's grants.
- **Workspace:** learn from its own authorized communications and explicitly
  promoted Project material. It knows only its own Project directory/permitted
  summaries, not other Workspaces. Membership is not a private-content, write or
  export grant.
- **Session/worker:** temporary context and candidate learnings have no right to
  publish themselves across owners. Assignment grants bound retrieval as well as
  publication; never preload sibling worker history by default.
- **Global coordinator:** owns its own context and authorized Workspace summaries
  and delegation results; no implicit Project directory or global memory assembled
  from private child chats. Wider human navigation is a separate principal.

The [coordinator ownership contract](../maia-swarm/architecture.md#coordinator-ownership-and-visibility)
applies to all memory, indexes, classifier inputs/results, caches and audit views.
Apply its ceilings before search, counts, ranking, model export and context load.
Shared resources are explicitly admitted projections, never a grant to discover
source siblings. Parent mediation and promotion retain full lineage on Node while
hiding inaccessible source identities from the receiving Project.

A user confirms an exact, versioned **learning policy** for the selected scope:
source sets, readers, allowed output kinds, retention, provider-export consent,
size/cost/concurrency limits and whether eligible learned procedures may be
published and used automatically. The setup must disclose automatic persistence
and reuse; permission to read a chat alone is insufficient. Existing Projects
without this policy remain disabled, not silently enrolled. Initial enrollment,
changing or widening the policy uses preview, trusted human confirmation,
revision checks and receipts. A coordinator may propose but cannot enable or
widen its own learning policy.

Inside that boundary, routine eligible updates are automatic: no per-note or
per-Skill confirmation popup. Node validates the frozen candidate, source access,
policy and expected revisions, then commits a version and receipt idempotently.
This is a proposed low-risk operation class, not reuse or bypass of a human-only
confirmation operation. The protocol must define and review its risk/exposure
and mechanical admission conditions before implementation; until then it is
unsupported. A model never confirms its own proposal or expands its policy.
Receipts identify the exact Node learning job/service actor, originating Session,
input identity and human-admitted policy revision, not a fictional human approval
by the generating model.

**Skill eligibility also needs a closed protocol extension.** The current Agent
`skills.eligibleRefs` allowlist is not automatically rewritten. At explicit
configuration admission, an authorized human may grant a bounded learned-Skill
class for exact Project/Workspace scopes to an Agent. At activation, Node
intersects that class grant, the learning policy, current access/export grants
and the admitted resource catalog to freeze exact eligible IDs and digests.
New generated resources can enter this already-granted class without per-item
configuration edits; the model cannot add a class, scope or tool grant. Workers
without the class must neither index nor load its learned Skills. Old Agent
schemas with only `eligibleRefs` deny this path; schema/contract parity is a
prerequisite, not an implicit wildcard or automatic migration.

Generated knowledge remains labelled untrusted context. Learned Skills remain
untrusted procedure text, not tools, executable extensions, grants or policy.
Automatic admission is limited to bounded prose and permitted source references;
new executable files, dependencies, tool grants, connectors, schedules, deploys,
agent definitions, evaluation rubrics and security rules require their own
existing approval paths. A Skill may describe an action, but every invocation
still passes normal Node authorization, containment and confirmation checks.
Schema validation alone cannot prove that prose is benign.

Project-to-Workspace promotion is always a separate explicit action. A Project
submits it through its bound parent route, not a sibling directory or direct
cross-Project bridge. Preview the
exact version/content, destination readers, source restrictions and dependencies;
require authorized source disclosure and destination write rights, trusted
confirmation, CAS/idempotency and a receipt. Redaction/generalization by a model
is not proof of permission to disclose. Private titles, paths and citations must
not leak through a shared Skill; refuse or omit inaccessible references. Workspace
reuse in a Project rechecks both grants and the destination worker's eligibility.
A learned convention can guide work but cannot override repository or Node policy.

## Automatic learning and reuse

1. **Observe bounded eligible work.** Trigger from committed submitted messages,
   corrections and settled results, using exact event watermarks. No passive
   microphone capture, unsent drafts, opt-out chats, ambient history or unrelated
   Projects. Persisted voice-derived messages use the same consent as text;
   raw audio and unsubmitted/full transcripts are not learning input by default.
2. **Extract and classify.** Identify durable facts, decisions, preferences and
   useful procedures. Record unknowns and disagreements rather than guessing.
   Link claimed success to actual verification/results; preserve the difference
   between "the user requested this process" and "this process was tested."
   Worker/model reports alone are not evidence that execution succeeded.
3. **Validate and version.** Deduplicate and consolidate eligible low-risk items,
   update learned Skills, and record added/changed/superseded versions. Ambiguous
   scope, conflicting user decisions, uncertain sensitive content or an attempted
   authority/configuration change stays pending or is rejected with a reason.
   Do not promote an inference over an explicit correction. Never overwrite
   repository or user-authored Skills, pinned or not; automatic revisions apply
   only to in-scope Node-generated resources, preserving corrections and pins.
   Repeated text is not independent corroboration.
4. **Publish within policy.** Ordinary notes and non-executable learned procedures
   become available automatically after Node admission, not stuck in a mandatory
   human proposal inbox. Surface a quiet "learned/updated" summary and source/diff
   inspector. Ask only when the change exceeds policy or needs a genuine user
   decision. Retried jobs retain their input identity; same-key changed content
   conflicts, and unknown writes reconcile receipts before new work.
5. **Equip later work.** On a new request or worker activation, Node may supply
   a bounded `untrusted-data` projection of policy-selected KB/memory items and
   eligible Skill metadata, with source grants and model-export consent checked
   for this recipient. Record selected/omitted items and reasons in the activation
   manifest. This extends the runtime-projection contract; the full memory store,
   raw history and Pi archives remain tool-only and are never preloaded. The Agent
   may choose a Skill itself, but must load its exact admitted revision/digest
   through the typed loader and frozen eligibility set. No user hand-selection
   requirement, bulk transcript injection, raw directory scan or silent mid-turn
   Skill replacement.
6. **Learn from corrections.** User corrections supersede inferred notes. Conflicts
   between explicit decisions require resolution, not blind last-writer-wins.
   Revocations, forgetting and source changes invalidate affected derived memory,
   Skill versions, indexes and caches before subsequent loading/export. Track
   already distributed versions and signal invalidation to active workers;
   recheck eligibility before subsequent admitted actions, stopping/rebuilding
   affected work when policy requires it. Context already sent to a provider
   cannot be retroactively erased; report that limit and any retained audit minimum.

Learned Skills are versioned managed resources, not mutable live prompts. Extend
resource provenance/admission contracts with a closed **policy-admitted generated
resource** variant: distinct from reviewed built-ins and explicitly pinned user
inputs; exact Workspace/Project scope, source lineage/digests, generator identity,
content revision/digest, learning-policy revision, eligibility-class grant and
receipt. Do not mislabel automatic admission as `explicitly-pinned`. Runtime
resource admission pins content for the activation but does not require per-item
user pinning or a configured `.maia` digest. Preserve existing resource contracts
and freeze the admitted version for each activation. Never overwrite repository
or user-authored Skills (including unpinned user resources), `AGENTS.md`,
Agent/Routine definitions or configuration. Exporting a learned Skill
to a reviewed `.maia` versioned input is a separate explicit operation; no automatic
Git commit, push or source-file rewrite. `.maia` must not become runtime memory
or transcript storage. This feature is not permission for the configuration
Maintenance Agent to rewrite its own inputs.

Use a bounded Effect-owned job within existing Node/Session services, not an
always-running model loop, new scheduler or separate learning provider. Coalesce source
events under stable input identities and finite budgets; expose pending, skipped,
failed and stale states, retry deliberately and reconcile on restart. Recheck
source access and policy at read, model export, commit and context load. A
revocation during extraction must block the late write. Cancelling a worker does
not turn partial work into verified knowledge. Failed extraction must not block
normal chat or execution; report that learning is behind rather than inventing
fresh memory. No silent provider substitution or paid background calls outside
the confirmed policy.

## User controls and delivery

The Workspace/Project knowledge view and public CLI/API/SDK must let a user:

- inspect knowledge, memory and Skills, with origin, trust, revision and actual use;
- correct, pin, supersede, revoke or forget exact items and see derived impact;
- pause automatic learning or revoke its policy, cancelling in-flight publication;
- distinguish pausing new learning from disabling retrieval of existing items;
- preview and explicitly promote reusable Project material to a Workspace;
- see conflicts and failures without approving every ordinary learned note.

Changing retention or deleting material has its own reviewed semantics, including
minimal audit retention and prevention of automatic resurrection from an older
source replay. Privacy exclusions and forget tombstones must apply to derivation
as well as retrieval. Explain what remains and why; do not promise to erase prior
exports, backups or immutable receipts without an implemented retention contract.

Deliver protocol schemas, risk/exposure and receipt policy → SDK → Node → CLI →
Agent/coordinator → Desktop, reusing the same operations for text and optional
voice. Source-class framing and progressive loading remain mandatory. The
[Agent architecture](./architecture.md#progressive-skill-loading) and
[capability disposition](../reference/cli.md#agent-codex-and-pi-config-capability-disposition)
distinguish this planned scoped learning from unsupported ambient Pi memory
injection. No operation ID or CLI command in this proposal is claimed to exist.

Acceptance belongs to [PF-06](../clients/portfolio-user-stories.md#pf-06--reuse-knowledge-without-leaking-or-fossilizing-it)
and [DF-06](../clients/portfolio-dogfood.md#df-06--library-retrieval-and-memory-correction):
prove automatic creation **and reuse**, not only successful storage or a manual
"save" path. Qualify protocol and privacy/race tests with deterministic fixtures
before any separately approved live-model quality evaluation. Release evidence
must separate mechanical behavior, semantic quality and runtime availability.
[PF-22](../clients/portfolio-user-stories.md#pf-22--isolated-coordinator-ownership)
and [DF-22](../clients/portfolio-dogfood.md#df-22--coordinator-isolation-and-parent-mediated-delegation)
also qualify discovery non-disclosure, owner-partitioned caches and parent-mediated
sharing. Automated selection and coordinator-authored questions follow
[R10a/R10b](../../ROADMAP.md#r10a--reusable-semantic-evaluation-foundation);
deterministic storage, manual retrieval and recovery are independent of AI readiness.
