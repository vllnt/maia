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

The implemented surface is intentionally small: the alpha protocol version,
generic request/response/event envelope metadata, structured response errors,
a bounded list of versioned capability descriptors, the versioned file-first
configuration document schema, and the private desktop-local lifecycle
messages. It exports validated configuration identifiers, includes, runtime
preferences, capability requests, opaque secret references, readiness,
authentication, `node.status`, `node.shutdown`, lifecycle, response, and
framing limits. `node.status` includes a compact bounded process-resource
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
release-qualified or enabled product behavior. `turn.interrupt` is a
runtime-discriminated release-disabled wire candidate: ordinary node/SDK/CLI
routing is callable for an exact active Pi conversation authorization, while
Codex remains limited to its internal test authority. Steer,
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

Session protocol v3 adds exact correlated `runtime`/`profile` fields for
`codex`/`codex` and `pi`/`pi-rpc`; legacy Codex v2 events remain decodable.
The shared Session and Turn methods cover Pi create/start/list/show/events and
send/show/interrupt without a parallel Pi command family. Turn content remains
bounded and assistant completion is represented durably, but the protocol
grants no executable, native-file, workspace path, tool, approval, credential,
provider, or release authority. These are release-disabled wire candidates;
node policy and authorization remain the enforcement boundary.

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

The source also owns the strict release-disabled `maia.voice/v2` candidates
`voice.pi.relay.preview`, `voice.pi.relay`, and
`voice.pi.relay.reconcile`. Preview accepts one confirmed text body bounded to
4 KiB, the active Workspace/context compare-and-set revisions, and a stable
command ID; the Node resolves the sole eligible public Maia Pi Session and
returns a short-lived one-time proof. Relay must present that proof with the
exact previewed intent and Session. Reconcile projects only
`previewed`/`expired`/`prepared`/`dispatching`/`acknowledged`/`outcome-unknown`
and public authority fields. Results remain `releaseQualified: false` and omit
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

New command-receipt, project/workspace, session, terminal, orchestration,
integration-authorization, local-node, and runtime-probe source is organized in
owned concept folders. The pre-existing
envelope, capability, configuration, and runtime-schema root modules retain
semantic names but are explicitly registered
for folder migration in
[SOURCE_ORGANIZATION.md](../README.md#source-organization); they are not the
target shape for new behavior. Compatibility versions live in the concept that
owns them and are shared by that concept's private Effect schema and public
facade; `index.ts` only curates the package API. Equal primitive values are not
merged unless they represent one compatibility rule that must change atomically.

The N1 process framing is four-byte big-endian length plus strict UTF-8 JSON,
one request and response per connection, a 1 MiB payload cap, at most 4096 data
events per frame, an 8 KiB startup record cap, eight concurrent connections,
and a five-second incomplete-frame deadline. The bearer credential is never
part of readiness or a response.

The planned worker/sandbox protocol and CloudEvents export are generated from
this registry when a real local consumer exists. MCP, ACP, and A2A remain
separate compatibility boundaries rather than aliases for Maia commands. See
[the execution specification](../../services/README.md#execution).

ADR-015 accepts a later generated Public operation catalog owned by this
package. It will enumerate every operation in one exact built public node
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
