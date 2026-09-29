# `@maiaos/protocol`

> **Publication status:** Source-implemented candidate, canary-only. npm
> canaries use the `canary` dist-tag for installation evidence and remain
> `releaseQualified: false`. No stable version is released. npm automatically
> creates a `latest` tag on first publication even with `--tag canary`; that tag
> points only to an unqualified canary and is not a stable-release claim.

Runtime-validated foundations for Maia protocol messages.

`@maiaos/protocol` is the framework-neutral schema source of truth, not the
application client facade. Desktop, native mobile, and CLI code consume these
contracts through `@maiaos/sdk`; they do not implement independent Node
transports. The Desktop renderer is an Expo web export hosted as local Tauri
content, not a standalone web control client.

This README records the currently implemented and source-candidate protocol.
The complete target registry, identifiers, lifecycles, envelopes, events,
receipts, cursors, artifacts, generation, and conformance rules are normative
in [`docs/reference/contracts.md`](../../docs/reference/contracts.md). Target
operations must not be advertised as implemented until their vertical slice is
observed at the real boundary.

The source now defines the transport contract for the unified Node API. The
explicit Node-only `@maiaos/protocol/node-profile` subpath owns deterministic
profile validation, hashing, and host-path resolution without exporting Node
built-ins from the package root. Its legacy socket and control-endpoint fields
remain compatibility values while product traffic uses the Node API. Every
existing bounded Node request method projects mechanically to
`POST /api/v1/operations`; `observe.events` alone projects to
`/api/v1/observations` over the `maia.node.observations.v1` WebSocket
subprotocol. The HTTP body reuses the existing request/response envelopes while
bearer and optional Invocation attachment authentication stay in headers. The
strict discovery descriptor admits only an exact dynamic
`http://127.0.0.1:<port>` origin and fixed operation/observation paths. The
observation handshake requires exact bounded scopes and defines snapshot,
event, heartbeat, gap, reset, error, and summary frames. Its opaque signed
cursor binds Node instance epoch, principal, policy revision, scope digest, and
event cursor; mismatches require reauthentication and a new snapshot rather
than client inference. These are protocol candidates only until the Node, SDK,
and product clients are migrated and proven at the real HTTP/WebSocket
boundary.

The implemented surface is intentionally small: the alpha protocol version,
generic request/response/event envelope metadata, structured response errors,
a bounded list of versioned capability descriptors, the versioned file-first
configuration document schema, and the strict desktop-local Node API discovery
descriptor. A module-local Task 42 prototype additionally validates one exact,
versioned active User, Device, client registration, team Workspace, User
membership, Device membership, and active-context scope. The prototype uses
`teamWorkspaceId` and a `team-workspace` kind so it cannot decode or reinterpret
the legacy execution `Workspace` or its Project/repository membership. It is
not exported from the package root, registers no operation, models no
membership collection or authorization decision, and has no SDK, Node, CLI,
Desktop, mobile, storage, credential, invitation, or remote-transport runtime.
The wider team Workspace proposal remains unimplemented.

The package exports validated configuration identifiers, includes, runtime
preferences, capability requests, opaque secret references,
Node API readiness and authentication, `node.status`, `node.shutdown`,
lifecycle, request/response envelopes, and their active transport limits. `node.status` includes a compact bounded process-resource
projection: active/tracked/watcher counts, immediate non-queued admission,
fenced/cleanup-unknown counts, capability and pressure enums, and one bounded
next-step code. It also carries one bounded latest-target observation summary
for CPU, RSS/peak RSS, process count, file descriptors, and read/write I/O,
including partial/unavailable coverage and per-tree-limit warning counts where
a budget exists. Ordinary Darwin-arm64 composition now projects the `macos_cooperative` variant
after verifying the embedded sibling helper during layer acquisition. The
variant explicitly says sampled, cooperative, no hard limits, no
observed-pressure auto-termination, `sourceCandidate: true`, and
`releaseQualified: false`; it does not imply that a process consumer is
admitted. It also owns the versioned project, repository, workspace,
check-out, mutation receipt, keyed `receipt.get` recovery, and bounded
`receipt.list` contracts used by the first durable CLI/node slice.
The release-disabled multi-project Workspace candidate adds
`workspace.membership.attach`, `workspace.select`, and
`workspace.context.show`. A server-owned context carries at most 32 unique
repositories with exact project ownership, one selected focus, and a versioned
system-prompt input snapshot bound to the same context and Workspace revisions.
The existing `Workspace.projectId` remains the immutable primary owner and must
occur in every context snapshot; selecting another member does not rewrite it.
Callers may identify an existing membership but cannot submit prompt text,
paths, membership snapshots, or project/repository revisions. Attach names the
target context and Workspace compare-and-set revisions. Select additionally
names the expected active Workspace and its context revision, fencing competing
cross-Workspace selections before returning the one atomically updated context,
Workspace, and receipt. The Node now persists that state together; the
operations remain release-disabled candidates until the orchestrator consumes
context switches atomically.

`receipt.list` is an ordinary read: default page 8, maximum 32, maximum
encoded page 64 KiB, optional `actor`, `afterCursor`, `method`, and inclusive
`since`/`until`. Items project `commandId`, `createdAt`, `method`,
`receiptId`, `state`, and `target.{id,type}` and omit `result`. `receipt.get`
is unchanged and still carries `result`. Classified help may mark the CLI
surface `implemented`; the public v1 line remains a source-implemented
candidate and is not release-qualified. It also owns strict versioned Session
create, start, list, show, and event-page contracts with explicit global and
Session-local cursors. The release-disabled S1 contract adds
`session.message.send`, `session.inbox.check`, and `session.inbox.ack`: strict
same-Workspace direct-Session message, FIFO pending-delivery, and individual
receipt-backed acknowledgement schemas. Sender/inbox identity is deliberately
absent from request parameters and is supplied only by IC1 authority. Exact
resolver composition routes the three methods and the explicit SDK/JSON CLI
candidate consumes one inherited credential per request; ordinary
resolver-disabled node composition refuses them. Session events expose start request, runtime start/resume/failure, and
recovery-request outcomes; native runtime identifiers stay private to the node.
The source also owns schema-v6 `turn.send`/`turn.show`/`turn.interrupt`, bounded
turn lifecycle, content projection, token-usage, and session-turn event
contracts. They are source-implemented public contract candidates, not
release-qualified or enabled product behavior. `turn.interrupt` is a fixed-Pi
release-disabled wire candidate: ordinary node/SDK/CLI routing requires exact
active Pi conversation authorization. Preserved Codex state remains readable
but receives no current public mutation route. Steer,
`session.interrupt`, approvals, and structured Session attachments remain
unimplemented. Schema v7 introduced the terminal availability aggregate; schema v9
extends it with the macOS live-terminal source candidate. Schema v10 is the
node's index-only receipt-list storage migration and does not rewrite this
terminal contract; see the [node README](../../services/node/README.md).
Its exact 13 active
public methods are `terminal.create`, `terminal.list`, `terminal.show`,
`terminal.events.list`, `terminal.read`, `terminal.controller.request`,
`terminal.controller.request.show`, `terminal.controller.acquire`,
`terminal.controller.release`, `terminal.input.write`,
`terminal.session.resize`, `terminal.session.signal`, and
`terminal.session.close`. Observer
attach/check/detach/resync, controller renew, restart, delete, and mutation
reconcile schemas exist only for the wider contract and remain unavailable or
inert at the node boundary. The active source candidate is real-boundary
proven but not release-qualified product behavior. Approvals, structured
Session attachment, and remote transport schemas remain planned.

It also owns the versioned ordinary-read `harness.installed.list` contract:
exact empty parameters and a schema-v2 five-item catalog projection for
Codex, Cursor, Grok, Mistral Vibe, and Pi. Detection, selection, and authorization
remain independent facts; `selected` and `authorized` are literal `false`,
and paths, versions, identities, credentials, and launch state stay off the
wire. The method joins the ordinary local-node request and success unions. It
is a source-implemented protocol candidate. The authenticated node handler,
`@maiaos/sdk` `listInstalledHarnesses`, and `maia runtime list` now project that
same ordinary read as a blocked, release-disabled candidate. The protocol
module still owns only the wire contract; it is not a mutation or
release-qualified product behavior.

The source also owns the strict release-disabled ordinary read
`provider.pool.list` under schema `maia.provider/v1`. Its empty request returns
at most 16 unique pool summaries, at most one default, and at most 16 KiB of
encoded result data. Summaries expose only pool/provider/model identifiers and
bounded total/available credential counts; credential and account identities,
paths, leases, health, quotas, and timestamps are not wire fields. The method is
registered in the local-node request and success unions and remains
`releaseQualified: false`.

The source now owns the release-disabled Pi RPC protocol candidates
`integration.plan.pi-rpc`, `integration.apply.pi-rpc`,
`integration.status.pi-rpc`, `integration.remove.pi-rpc`, and the `pi-rpc`
variant of `runtime.probe`. Plan/status preserve the exact Node interpreter, Pi
entry, and bounded package closure/manifest identity required by ADR-009;
requests accept no path or identity authority. Plan/status expose the exact
owner set `pi-rpc-probe`, `pi-rpc-session` and
`conversationPolicyRevision`. The probe result remains fixed to one
request-scoped probe, exact disable-automatic-work/`get_state` operations,
`modelTurn: false`, and `releaseQualified: false`.

Session protocol v4 exposes one fixed Pi contract. Session create, projections,
events, turn send, and turn interrupt no longer accept or reveal runtime/profile
selection. The Node stores `pi` / `pi-rpc` privately for new rows, while
migration-compatible projection still decodes durable schema-v2 Codex and
schema-v3 Codex/Pi Sessions, events, and receipts into the neutral v4 public
shape. Preserved legacy rows remain readable but cannot be started through the
current API. Turn content remains bounded and assistant completion is
represented durably, but the protocol grants no executable, native-file,
workspace path, tool, approval, credential, provider, or release authority.
These are release-disabled wire candidates; node policy and authorization remain
the enforcement boundary.

The source now also owns `maia.integration-authorization/v1` and the four
strict local-node methods `integration.plan.codex`, `integration.apply.codex`,
`integration.status.codex`, and `integration.remove.codex`. Request schemas
accept only the fixed `codex` identity, plan ID, and stable command ID where
needed; executable paths, digests, owner allowlists, adapters, and policy
revisions are rejected as caller authority. Plans are bounded to 8 KiB, status
is exactly one item and at most 2 KiB, authorization states preserve
`revoking` and `cleanup_unknown`, and every result fixes
`releaseQualified: false`. Apply/remove carry durable receipt projections;
remove preserves both definite `revoked` and uncertain `cleanup_unknown`
outcomes. The wire path is source-qualified through the exact built lifecycle
at revision `80631fb5c9adeb38ab58b12a7db80647161d5871`. These remain
release-disabled candidates, not Codex product enablement or release
qualification.

The source also owns the strict `maia.orchestration/v1` candidate and twelve
local-node methods for bounded Run creation/list/show, Run-scoped compact Task
list, Run-scoped Task show, Run-scoped Dispatch show, Run/Dispatch inbox check/individual acknowledgement, coordinator
Question open/reply/cancel, and unavailable-Terminal Dispatch settlement.
`run.list` is a workspace-scoped page of compact Run records with an opaque
sequence cursor. `run.task.list` is a Run-scoped, oldest-first page of
objective-free Task summaries with the same cursor family. `run.task.show` is
the keyed list sibling that returns one full `OrchestrationTask`, including
its objective, without the Run aggregate. `run.dispatch.show` is the keyed
Run-scoped sibling that returns the one existing `OrchestrationDispatch`
without the Run aggregate, worker assignment, or preamble. The family's
canonical validator enforces
per-field plus aggregate UTF-8/encoded bounds and the longest path through a
converging DAG before transport or storage. Public local-node request/result
facades are compile-time checked in both directions against private Effect
Schema inference, and runtime excess-property tests prevent a caller-supplied
Question sender. Worker/lease, Gate, watch/wait, execution, automation, and
remote-principal contracts are not present; orchestration gains no direct
terminal-control authority from the separate live-terminal candidate.

The source also owns the bounded `maia.execution/v1alpha1` W0/W1a candidate and
three local-node methods: `execution.catalog.get`,
`workspace.execution.show`, and the receipt-backed
`workspace.execution.configure`. W1a additionally exports an internal command
contract with only an absolute executable, bounded argv, an instance revision,
and a command ID; it has no caller environment or cwd. Its strict
prepared/running/terminal projection bounds base64 stdout/stderr and
distinguishes clean settlement from `outcome_unknown`. The specialized schemas
are exported from `@maiaos/protocol/execution-candidate`; W1c registers
`execution.command.run` in the local-node request/result union without adding
them to the broad root barrel. The same candidate subpath now owns the registered, release-disabled
`execution.file.read` contract: one portable relative path bounded to 4,096
UTF-8 bytes and 128 segments, a 65,536-byte result, and receipt-correlated
prepared/running/terminal states. It grants no arbitrary path, write, watch,
search, or ordinary node authority; the typed SDK and JSON CLI projections do
not change that denial. The registered catalog remains an exact one-provider, one-profile, one-policy
tuple: the built-in `local-host` provider is `trusted_host`, agentless, unbound,
and not release-qualified. Schema v21 stores a second release-disabled
`Local worktree` profile for the W2 candidate; it remains deliberately absent
from the current execution catalog and grants no provider selection authority. Its exact
unsupported-capability tuple is `isolation`, `ports`, and `snapshots`. Result
schemas relate workspace and binding identity/revision, selected source/profile, and
receipt actor/method/target/aggregate revision. No result can represent a ready
provider: resolution is always `unavailable` with
`local_provider_unbound`. Setting the built-in execution selection also binds
one folder-bound instance to a ready local-main workspace's registered
canonical primary checkout. `workspace.execution.show` projects that optional
identity; it cannot represent a ready process, snapshot, port, or placement.
Schema and durable command-state availability do not admit a target: ordinary
composition still rejects command dispatch, and SDK/CLI exposure, process
launch and remote execution remain absent. The private
`@maiaos/protocol/execution-candidate` subpath now also defines schema-v20
immutable initial `SessionPlacement` and `AttemptPlacement` records. They bind
one owner exclusively to the existing folder-bound instance at revision/fence
`1` and project process authority and Worker lease as explicitly unavailable.
The release-disabled local-node/SDK/CLI candidate now exposes only initial
create and keyed show; it adds no relocation, provider handle, lease ID, renewal,
or execution effect. The private candidate subpath now additionally defines
the schema-v21 `execution.worktree.*` and clean-Git `execution.checkpoint.*`
contracts. Schema v21 adds the second profile plus bounded receipt-correlated
create/import/status/reconcile, two-step removal, checkpoint operation, physical
identity, and restart-fencing ledger. The fixed-system-Git adapter consumes
these candidate contracts, and the exact eight methods are now registered in
the local-node request/success unions and typed SDK/JSON CLI. No lease, relocation,
sandbox, remote effect, product enablement, or release qualification follows.

The source also owns the release-disabled Node-authoritative voice
orchestrator contract. `voice.orchestrator.context.show` accepts no identity
input and returns one fresh ephemeral scope bound to the active
Workspace/context revisions, the versioned prompt plus digest, and exactly one
protocol-generated `maia` tool. Its provider-facing declaration is an object
with an action enum and optional utterance: OpenAI Realtime rejects top-level
union schemas. Node independently retains the strict action union, requiring
utterance for `ask` and rejecting it for `status`. Tool declaration validation
ignores JSON object-key order (including native transport reserialization), while
requiring the exact generated keys, values, and array order; the wire version is
unchanged.
`voice.orchestrator.tool.call` validates a
bounded raw Realtime tool event and admits only `ask` or `status`. `ask` creates
a relay preview but exposes the proof and exact body only to the trusted client
result; the model receives a proof-free confirmation-required result. `status`
receives only a bounded safe Node projection. Calls are idempotent per scope and
tool-call ID, capped at 16 per scope, and retained across at most four active
contexts. Neither action confirms, relays, executes generic operations, or
grants shell, filesystem, process, network, credential, or terminal authority.

The release-disabled `maia.voice-managed-turn/v1` operations
`voice.managed-turn.preview` and `voice.managed-turn.confirm` use the exact
Node-issued scope/prompt digest, Project, Session/revision, tool-call ID and
bounded utterance. Node derives actor, command identity and expiry. Preview
returns a proof-bound intent without executing; trusted confirmation atomically
queues the existing managed turn and returns the original `TurnSendResult`
(`method` and receipt method `turn.send`). Receipt recovery uses `turn.send`,
not a synthetic voice receipt. Both operations have typed SDK and live Node
handlers; CLI, Desktop, mobile, Agent and model-tool projections are explicitly
absent. The Node model `ask` action retains the separate external relay path. A trusted
Desktop projection may explicitly route `ask` through the public managed preview
operation instead. Its proof-free model result uses the distinct
`maia.voice-managed-preview-result/v1` variant, `managed-maia-agent` authority,
and `awaiting-confirmation` status, with exact Session/revision, command and
expiry. Existing external-relay result versions and shapes are unchanged. The
new result variant grants no model confirmation or execution authority.
The additive `maia.voice-managed-status-result/v1` model-result variant projects
only a captured managed activation's retained submitted turn: exact Node phase,
Session/turn identity, optional bounded reason and up to 2,048 UTF-8 bytes of
agent text with an explicit truncation flag. No submission and unknown read
outcome are distinct from Node completion. Status arguments still accept no turn
ID. Proof, receipt and interaction authority are absent; external-relay versions
remain unchanged. Agent output remains untrusted data under the existing prompt.

The strict release-disabled `maia.voice/v2` candidates
`voice.pi.relay.preview`, `voice.pi.relay`, and
`voice.pi.relay.reconcile` remain the separate mutation authority. Preview
accepts one confirmed text body bounded to
4 KiB, the active Workspace/context compare-and-set revisions, and a stable
command ID; the Node resolves the sole eligible public Maia Pi Session and
returns a short-lived one-time proof. Relay must present that proof with the
exact previewed intent and Session. Reconcile projects only
`previewed`/`expired`/`prepared`/`dispatching`/`acknowledged`/`outcome-unknown`
and public authority fields. The public `voice-pi-relay` subpath now reuses the
same Effect parser facades as the operation contract, removing the duplicate
handwritten wire parser. UTF-8 body limits, timestamps, strict fields, and receipt
identity are checked by that one canonical implementation. Results remain `releaseQualified: false` and omit
the body, proof (except at preview issuance), private runtime identity, raw
audio, transcript history, paths, providers, and generic tool authority.

The source also owns the Client-only `context.show` Invocation-context
candidate: exact empty parameters, a 16 KiB display-safe projection, at most
32 unique allowed-action codes, `attachmentUsed: false`, and
`node_context_unavailable` / `context_override_forbidden` error codes.
`nodeId` is optional on `maia.invocation-context/v1` and is omitted from IC0
Client projections until ADR-014 NodeBootstrap allocates an authoritative
value. Session/Run/Dispatch principals, related IDs, device IDs, and issue/expiry
timestamps remain absent from the IC0 projection and are not inferred. The
private IC1 prerequisite contract now validates one Session/Workspace/process
owner binding, at most 32 unique actions, issue/expiry, state/revision, and only
a SHA-256 credential digest on issue; its projection omits credential material.
It does not yet issue or resolve an attachment. Credential bytes,
protected-handle locators, filesystem paths, provider handles, and
caller-selected identity claims are not wire fields. Issue/renew/revoke remain
node-internal fail-closed refusals and are not public protocol methods. This
is a source-implemented candidate, not release-qualified product behavior.

For that contract, `ready` means the supported App Server version completed
initialize/initialized and a read-only account protocol acknowledgement. It is
not a login, model-availability, or turn-readiness claim. Windows uses the
structured `platform_unsupported` incompatible reason until the node qualifies
lifetime process-tree ownership there.

Public TypeScript types are inferred from the runtime schemas in their owning
protocol module. The package does not maintain a parallel shared-types file.
Effect Schema is the private validation implementation; callers see the
Maia-owned synchronous `RuntimeParser<T>`/`RuntimeSchema<T>` facade rather than
Effect AST or service types. Service-only filesystem, SQLite, Effect runtime,
and XState models are intentionally excluded.

`@maiaos/protocol/agent-definition` defines the data-only
`maia.agent-definition/v1` ordinary Agent candidate. Maia and other definitions
use the same strict schema: logical `key`, exact `version`, descriptive `name`,
bounded `prompt`, pinned `provenance.source`, pinned `skillRefs`, and unique
`requestedOperationIds` from the current local-node method registry. Keys and
versions are 1–128 ASCII identifier characters; names are 1–128 UTF-8 bytes,
prompts 1–16,384 UTF-8 bytes, and each list has at most 32 entries. Empty lists
are valid; duplicate Skill keys and operation IDs are not. Provenance identifies
a distribution or user source artifact by logical key/version/content digest,
not a filesystem locator. Skill references likewise require explicit later
resolution, never ambient paths. Prompt text has no independent digest: the
whole definition digest covers it.

`AgentDefinitionReference` pins `key`, `version`, and `contentDigest`
(`sha256:` plus 64 lowercase hexadecimal digits). `AgentDefinitionSnapshot`
pairs that reference with the definition and validates equal keys and versions.
`encodeAgentDefinition` validates and produces compact JSON with recursively
sorted object keys, preserving array order and string bytes without Unicode or
whitespace normalization. Node must compute SHA-256 over that encoding's UTF-8
bytes and compare the reference digest before accepting a snapshot. This schema
validates digest syntax, not hash equality, source availability, review, or
provenance authenticity. It does not resolve versions or substitute latest.

Canonical local-node method metadata now explicitly classifies every current
operation as `eligible`, `human-only`, or `unsupported` for Agent definition
requests. `LOCAL_NODE_METHOD_EXPOSURE` and its derived
`AGENT_REQUEST_OPERATION_IDS` are exported through `agent-definition` for shared
authoring projections. New methods require a classification at typecheck; no
name/prefix inference or per-Agent allowlist exists. The reviewed request catalog
is `node.status`, `session.list`, `session.show`, `turn.show`, and
`voice.managed-turn.preview`. `node.status` retains the ordinary generic-read
consumer used by definitions. Confirmation and raw turn dispatch are human-only;
unreviewed operations remain unsupported. Authored schemas still admit registered
IDs, while Node rejects ineligible requests after strict snapshot verification.
This is request eligibility, not SDK/CLI execution availability or Agent tools:
feature `projections.agent` remains false and bound activation remains unsupported.

The `agent-definition` subpath also exports the private staged
`maia.agent-worker-operation/v1` receiver contract. Its sole request is
`session.show` with a bounded request ID; it accepts no target, actor, parameters,
or grant. The response correlates that ID with the existing public Session show
projection and has a 64 KiB encoded ceiling. Node's receiver limits request frames
to 1 KiB. This additive candidate does not change the managed worker NDJSON
protocol, register a public operation, or enable bound activation. The worker
connection and ambient-tool-free factory remain incomplete.

The same `agent-definition` subpath exports the strict, denial-only
`maia.agent-permission-preflight/v1` contract. It pins exact Session/Workspace
IDs and revisions plus the definition reference. `status` is always `denied`,
`reason` is `explicit_agent_grant_unavailable`, and `grantedOperationIds` must be
empty. Node activation/recovery consumes this record; it is not a public request,
a grant, an authorization issuer, or a worker operation channel. Positive status,
nonempty permissions, and excess authority fields are rejected. An eventual
positive contract requires explicit Node-owned issuance and reviewed adapters;
this additive candidate does not change existing Session wire shapes.

The release-disabled `session.agent-permission.preview` and
`session.agent-permission.confirm` contracts add explicit Node-owned grant review.
Both are classified human-only, never Agent-request-eligible or model tools.
Inputs bind exact Session/Workspace IDs and revisions, a pinned `definitionRef`,
1–32 eligible operation IDs, and a stable `commandId`. Node normalizes request
operation IDs as a sorted unique set; preview and grant outputs require that
canonical order. Preview carries Node-issued actor, digest, proof, and a forward
issue/expiry interval. Confirmation requires the exact binding, digest and proof;
its successful receipt must match the grant actor, command, Session target,
method and revision. Excess authority fields are rejected at every boundary;
confirmation results contain no proof. These additive wire candidates do not
replace denial-only activation preflight or enable bound workers, dispatch,
model authorization, or a release.

Session creation now accepts optional `definitionRef`; public Session and created
event projections expose optional `agentDefinitionRef`, never the full snapshot.
Unbound v4 shapes are unchanged. Node storage binds immutable verified snapshots;
bound activation remains unsupported pending runtime policy. No definition ships
here, and no new operation, default provisioning, prompt loader, or tool grant is
added. Requests are not admissions. Actor, Workspace, paths, raw snapshots, and
admitted-tool authority remain excluded from definition input.

## External interaction contract candidate

The additive human-only `interaction.create/list/show/respond/cancel` methods
join the canonical request/result union, exposure classification and receipt
partition. Their root-exported request/result parsers and inferred types retain
literal text, exact Project/Session scope, record-only disposition and null
activation identity. Safe projections omit answers; authorized detail shapes
require complete same-principal response metadata and frozen choice membership.
Mutation receipts bind actor, command, method, target, revision and time. All
results are bounded to 64 KiB, including nominally 100-row list pages. See the
[interaction module contract](./src/interaction/README.md).

Public SDK bindings, Node Effect storage/control routing and CLI projections
are implemented as source candidates. SQLite migration v37 adds immutable
creation/resolution rows; Node owns actor/scope checks, clock-only expiry, quotas,
signed cursors and journal/CAS/replay. Invocation attachments remain denied.
Malformed mutation acknowledgements require same-key reconciliation, not a new
command. Desktop, built-Node/native dogfood and independent acceptance remain
unfinished. These are not model tools, confirmations or release qualification.
Existing payloads remain unchanged. The approved facade adds one declaration file to the measured
65-file public graph; the 66-file ceiling retains the existing byte and
runtime-dependency leakage checks.

## Project metadata contract candidate

The additive human-only `project.create.preview`, `project.create.confirm`,
`project.rename.preview`, and `project.rename.confirm` contracts are registered
with strict schemas, receipt-filter parity and typed SDK bindings. Only the
confirmations issue receipts. Existing Project, registration and Session payloads
are unchanged. Creation binds an existing container revision and creates metadata
only; rename binds Project revision and selected container identity. Neither
operation supplies repository or execution-directory authority or Session readiness.

Root exports provide `Project{Create,Rename}{Preview,Confirm}{Parameters,Result}`
and the corresponding lower-initial schema names. The exact fields, replay rules,
paged membership semantics and single-writer Node handoff are recorded in
[Workspace hierarchy delivery](../../docs/clients/workspace-hierarchy-delivery.md#project-metadata-protocolsdk-handoff-candidate).
These are protocol/SDK-only release-disabled candidates, not implemented Node,
CLI or Desktop behavior. Independent review remains required.

## Container contract handoff (protocol/SDK candidate only)

The additive `maia.container/v1` record is a user Workspace container, not an
execution Workspace. Its fields are `id` (`container_` plus ASCII letters,
digits, `_` or `-`, within the existing identifier bound), `name`, positive
canonical decimal `revision`, `createdAt`, `updatedAt`, and `schemaVersion`.
Names use the existing Project trim/length/control rules; duplicate names are
allowed. No Project, repository, execution Workspace, or Session wire shape is
changed. Node persistence, migration, handlers, CLI and Desktop are not supplied
by this contract-only slice.

The root exports `Container`/`containerSchema` and
`ContainerProjectSummary`/`containerProjectSummarySchema`. The exact operation
families below each export `Container<Stem>Parameters`,
`container<Stem>ParametersSchema`, `Container<Stem>Result`, and
`container<Stem>ResultSchema` (lowercase initial `container` in schema names):

| Method                     | Stem            | Parameters                                                    |
| -------------------------- | --------------- | ------------------------------------------------------------- |
| `container.list`           | `List`          | required `limit` 1–100, optional `afterCursor`                |
| `container.show`           | `Show`          | `containerId`, required `limit` 1–100, optional `afterCursor` |
| `container.create.preview` | `CreatePreview` | `commandId`, `name`                                           |
| `container.create.confirm` | `CreateConfirm` | same create input plus `inputDigest`, `proof`                 |
| `container.rename.preview` | `RenamePreview` | `commandId`, `containerId`, `expectedRevision`, `name`        |
| `container.rename.confirm` | `RenameConfirm` | same rename input plus `inputDigest`, `proof`                 |

List returns `items` and optional `nextCursor`; show returns `container`,
bounded `projects` (only `id`, `name`, `revision`), and optional `nextCursor`.
Both include their exact `method`. Pages contain at most 100 unique identities;
cursors use the existing bounded protocol-identifier grammar and are opaque to
clients. Node must bind cursor interpretation to actor, operation and exact
container scope, reject invalid/stale cursors, and enforce requested page limits.

Previews include the normalized input, exact method, Node-derived `actorId`,
`issuedAt`, strictly later `expiresAt`, `inputDigest` (`sha256:` and 64 lowercase
hex digits), and a 43-character URL-safe `proof`. Create preview additionally
returns the Node-reserved `containerId`. Preview is not a mutation and issues no
receipt. Node must bind its retained proof to the operation, normalized input
digest, actor, issue/expiry interval, command, exact target and rename revision.
Confirmation takes no caller actor/time or arbitrary target on create; Node
resolves that target exclusively from the retained proof. Schema validation
checks syntax and cross-field relations, not cryptography or authorization.

Only confirmations mutate and appear in receipt filters. Their result contains
`method`, `actorId`, `commandId`, `inputDigest`, `container`, `delivery`
(`new`/`duplicate`) and the existing successful `receipt`; rename additionally
returns `expectedRevision`. Receipt actor, command, method, target
`{ type: "container", id }`, aggregate revision and creation time must match the
result container and its update time. Create starts at revision `1` with equal
creation/update times; rename advances exactly one revision. Results never
return proof. Node must atomically compare-and-set, persist the mutation and
receipt, and replay the original result for the same idempotency key/binding
without mutation, including after later renames. A changed binding must fail,
not reuse a command. Recovery must reconcile an existing receipt before treating
an already-consumed or expired preview as a new failure. Authentication, proof
validation, expiry, CAS and replay remain Node responsibilities.

All six methods join the canonical request/result unions and exposure/receipt
partitions. Reads are Agent-request `unsupported`; previews and confirmations
are `human-only`, never model authorization. They have no Node runtime handler
in this slice and remain release-disabled. The next Node worker must add an
explicit dispatch branch before the Project/Workspace fallback in
`services/node/src/application/control-request.ts`; otherwise that exhaustive
consumer intentionally fails to compile against the enlarged union.

The package has no direct Zod dependency. This is an accepted pre-1 API
migration: named exports, parsed values, strict wire behavior, `parse`,
`safeParse`, and parse-only factory inputs are preserved, while Zod-specific
schema methods, classes, and error formatting are not. See
[ADR-008](../../services/README.md#adr-008).

Effect's isolated production closure is larger and includes optional native
and lifecycle-capable transitives; this repository's denied-build policy is
not inherited by downstream package managers. Exact archive, unpacked-file,
and install-closure observations live in the
[benchmark ledger](../../services/README.md#benchmarks) rather than this packaged README,
whose own bytes would otherwise invalidate its measurement. Downstream install
size and authority must be measured separately for each release. SDK/node
consumers already install Effect and avoid carrying a second validator.

All protocol source is organized in owned concept folders such as `envelope/`,
`capability/`, `configuration/`, `runtime-schema/`, `local-node/`, and
`voice/`, following the repository scope-first source-organization contract.
Each folder
has an export-only `index.ts` and colocated tests. Package subpaths keep their
names: `feature-registry`, `node-profile`, `voice-orchestrator`,
`voice-pi-relay`, `execution-candidate`, and `invocation-context-candidate`
resolve to export-only entry modules inside their owning folders. Compatibility
versions live in the concept that owns them and are shared by that concept's
private Effect schema and public facade; `src/index.ts` only curates the
package API. Equal primitive values are not
merged unless they represent one compatibility rule that must change atomically.

The planned worker/sandbox protocol and CloudEvents export are generated from
this registry when a real local consumer exists. MCP, ACP, and A2A remain
separate compatibility boundaries rather than aliases for Maia commands. See
[the execution specification](../../services/README.md#execution).

`@maiaos/protocol/feature-registry` exposes a static compile-time registry
for voice and the read-only portfolio candidate. Portfolio binds existing
`container.list/show` and `session.list/show` operations to their existing SDK,
CLI and Node executors and reviewed Desktop transport. It adds no operation,
mutation, mobile/voice tool exposure, or resource grant. Containers remain human
Workspaces, distinct from execution `workspace_*` identity.

The voice descriptors form a small source-conformance registry. Its seven descriptors bind existing
protocol methods to risk and exposure policy, SDK operation names, the Node
handler family, reviewed Desktop transport, and the only two model-callable
voice actions. It also identifies the reviewed versioned rule and Skill inputs;
it registers no handler implementation or dynamically loaded code. Every entry
remains release-disabled, CLI/Agent exposure is absent, and mobile is explicitly
unavailable. Registry metadata is
not authorization or runtime availability: Maia Node still validates and owns
every effect, confirmation, receipt, and result. Further feature descriptors
are added only with their complete vertical slice; there is no directory scan
or dynamic module loading.

This bounded source-conformance registry is not the reflective catalog accepted
by ADR-015. ADR-015 accepts a later generated Public operation catalog owned by
this package. It will enumerate every operation in one exact built public node
protocol with a stable ID, lifecycle/status metadata, bounded input/output
schema references, idempotency/revision requirements, Capability/Approval
metadata, cursor/stream behavior, and documentation route. `@maiaos/sdk`, `maia
api`, classified `maia help --json` index and family pages, and the eligible injected Notebook bridge will derive
from one digest-bound registry and fail their build/conformance gate on drift.

The registry will not include roadmap-only methods, CLI presentation,
NodeBootstrap, database access, Worker administration, provider internals, or
private service protocols. Descriptors are public metadata rather than grants
or availability decisions; resource authorization still occurs per invocation.
No catalog or Notebook schema is exported today. See the [accepted Notebook
contract](../../services/README.md#execution--portable-notebooks) and
[ADR-015](../../services/README.md#adr-015).

The node-mediated device-capability endpoint, grant, invocation, and receipt
schemas remain planned and absent. They are distinct from both protocol
capability descriptors and execution-instance capabilities; see
[Device capabilities](../../services/README.md#device-capabilities).

The `maia.protocol/v1alpha1` identifier marks this bootstrap schema. It does not
define a compatibility window; that requires the planned protocol-versioning
ADR. Capability names and versions declare support only; they do not grant
permission.
