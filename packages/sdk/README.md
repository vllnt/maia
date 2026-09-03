# `@maiaos/sdk`

> **Publication status:** Source-implemented candidate, canary-only. npm
> canaries use the `canary` dist-tag for installation evidence and remain
> `releaseQualified: false`. No stable version is released. npm automatically
> creates a `latest` tag on first publication even with `--tag canary`; that tag
> points only to an unqualified canary and is not a stable-release claim.

Transport-neutral client primitives for the Maia protocol.

This README records the current SDK surface. The complete target operation and
wire contracts are in
[`docs/reference/contracts.md`](../../docs/reference/contracts.md), with exact
CLI projections and JSON examples in
[`docs/reference/cli.md`](../../docs/reference/cli.md).

`@maiaos/sdk` is the only supported Node-facing product-client boundary for
Maia Desktop, native mobile/tablet, and `@maiaos/cli`. The Tauri Desktop
application happens to host an Expo web export, but Maia does not expose a
standalone web control client:

```text
product client ──► @maiaos/sdk ── runtime transport ──► maia-node
                         ╲                              ╱
                          ╲══ package dependencies ═══╱
                                  ▼
                           @maiaos/protocol
```

Clients own presentation and select a connection profile. SDK transports own
local IPC or remote HTTP/WSS mechanics; clients must not open a parallel node
transport, access node storage, or supervise runtimes directly.

## Target observation client

The planned live API is one transport-neutral observation client generated from
the Protocol contracts:

```ts
client.observations.snapshot(query, options);
client.observations.subscribe(query, { after, signal });
client.observations.session({ agentSessionId, includeContent }, options);
client.observations.pipeline({ processorId, partitionId }, options);
```

`subscribe` opens one aggregate authorized feed for any number of Projects,
Sessions, and domains; it does not open one Node or worker connection per
Session. It yields `ObservationBatchV1` with a signed resumable cursor and
watermark. Local IPC and remote WSS implementations must pass the same
snapshot/replay/gap/policy-revocation fixtures. SSE may project the same frames
for compatibility but cannot define another schema.

Subscription buffers are client-local and bounded. Slow-consumer termination,
reconnect, cursor reset, diagnostic coalescing, and coverage gaps are typed
results. No SDK callback can backpressure a worker or provider stream. Session,
Swarm, Node, provider, mobile, desktop, TUI, and voice views all consume this
one Node-owned API. These methods remain target contracts until their complete
Protocol -> Node -> SDK -> CLI fixture slice is implemented.

The shared Expo client's Swarm Canvas consumes this aggregate API through
`@maiaos/client-core`. It never opens a stream per Agent Session, and renderer
selection between 2D and any later qualified 3D implementation does not alter
the SDK schema or subscription. See the
[Desktop and mobile client architecture](../../docs/clients/architecture.md).

The SDK is also the mandatory middle layer for every planned Project, Agent,
Session, Routine, Skill, trace, provider, Swarm, voice, and A2A vertical slice.
A node handler or CLI parser without the matching
bounded protocol and transport-neutral SDK operation is not a complete
headless feature. This includes planned recommendation/install/sync operations
for the exact-version `maia-cli` and `maia-orchestration` Skill bundles.

The package validates generic request and response envelopes, correlates
responses, preserves structured protocol errors, and forwards standard
`AbortSignal` cancellation. Its main export remains transport- and
platform-neutral. Protocol validation is implemented by Effect Schema behind
the Maia-owned facade; custom request/output validators still need only a
synchronous `parse(unknown)` method and do not expose Effect types.

The typed local-node client currently exposes status/shutdown, project
register/list/show, workspace list/show, explicit repository attachment, and
durable receipt lookup through keyed `getReceipt` and bounded no-payload
`listReceipts` (`receipt.list`). The CLI may project a compact page; this
client stays lossless over the list schema, which already omits `result`.
The release-disabled multi-project candidate adds lossless
`attachWorkspaceMembership`, `selectWorkspace`, and `showWorkspaceContext`
methods. Attach and select preserve exact Workspace/context revision fences and
stable command IDs; context show accepts no caller-selected identity. The Node
now owns durable bounded membership and active-context state, while all three
operations remain release-disabled candidates until later orchestration and
release qualification slices are complete. `previewVoiceToPi`,
`relayVoiceToPi`, and `reconcileVoiceToPi` expose the strict three-step voice Pi
relay contract. Preview returns the sole Node-resolved public Session and one
short-lived proof; relay requires that exact proof and intent; reconcile exposes
only bounded public lifecycle state. The SDK rejects mismatched commands,
Workspace/Session identity, or authority revisions and never exposes private
runtime identity. All three remain `releaseQualified: false`.
It also exposes `probeRuntime`, which uses the same authenticated transport to
request either the node-owned Codex compatibility probe or the release-disabled
Pi RPC source candidate. A Pi result is explicitly request-scoped and
no-model, lists only `set_auto_retry`, `set_auto_compaction`, and `get_state`,
and remains `releaseQualified: false`; the SDK does not infer installation or
provider availability from the request.
`listInstalledHarnesses` is the transport-neutral client for the candidate
`harness.installed.list` ordinary read: exact empty parameters and the closed
schema-v2 five-item catalog (`codex`, `cursor`, `grok`, `mistral-vibe`, `pi`) with
`selected` and `authorized` fixed to `false`. The CLI may project a smaller
agent-efficient view; this method keeps the full protocol result. It does not
launch, select, authorize, or probe a harness, and it is not release-qualified
product behavior.

`listProviderPools` is the typed transport-neutral client for the
release-disabled `provider.pool.list` ordinary read. It accepts only empty
parameters and returns the bounded credential-free `maia.provider/v1` pool
summary. It does not reveal credentials, accounts, paths, leases, health,
quotas, or timestamps and does not select a pool or grant provider authority.

The neutral execution candidate is exposed losslessly through
`readExecutionCatalog`, `showWorkspaceExecution`,
`configureWorkspaceExecution`, the W1 `runExecutionCommand` and
`readExecutionFile`, and W0-P `createExecutionPlacement` /
`showExecutionPlacement` source candidates. The first two are ordinary reads; configure is one revision-fenced,
stable-command-ID mutation used by the CLI's separate `workspace execution set`
and `workspace execution clear` grammar. Run accepts only absolute executable, bounded argv, instance revision, and
command ID—never caller environment or cwd. File read accepts one bounded
portable relative path and returns at most 65,536 bytes plus its digest. Ordinary
node composition still denies both; only exact internal test authority composes
the implementations. These operations remain release-disabled and do
not turn `local_provider_unbound` into product availability. Initial placement
records only bind a Session or Attempt identity to one existing folder instance
at revision/fencing epoch `1`; process authority and Worker lease remain
explicitly unavailable, with no relocation or provider effect.

W2 adds lossless `createExecutionWorktree`, `importExecutionWorktree`,
`showExecutionWorktreeStatus`, `reconcileExecutionWorktree`,
`planExecutionWorktreeRemove`, `removeExecutionWorktree`,
`createExecutionCheckpoint`, and `showExecutionCheckpoint`. The SDK validates
request/response identity and exposes no branch/path selection for create, force
removal, environment, credential, lease, relocation, sandbox, remote, or
provider field. These methods use only authenticated local transport and remain
release-disabled `trusted_worktree` candidates; the SDK itself performs no Git
or filesystem work.

The typed local-node client now also exposes `planCodexIntegration`,
`applyCodexIntegration`, `statusCodexIntegration`, and
`removeCodexIntegration`. They losslessly validate the strict
`maia.integration-authorization/v1` results and accept no caller-selected
executable identity or policy fields. Apply and remove preserve stable command
IDs and mutation recovery through the Node transport. The SDK grants no process
authority and performs no filesystem inspection or cleanup itself. The exact
SDK/authenticated-IPC path is source-qualified at revision
`80631fb5c9adeb38ab58b12a7db80647161d5871`; all four operations remain
release-disabled candidates and do not enable a Codex consumer.

The client also implements the lossless release-disabled
`planPiRpcIntegration`, `applyPiRpcIntegration`, `statusPiRpcIntegration`, and
`removePiRpcIntegration` source-candidate methods. Their separate schema-v14
Pi authorization carries exact Node 24.19.0/Pi 0.84.2 interpreter, entry,
package-closure, session-format, owner-set, and conversation-policy identity
while accepting no caller path, native file, tool, workspace path, credential,
or provider field. These transport methods do not grant authority, start a
runtime, or establish execution-provider availability.

The durable session ledger foundation is source-callable through
`createSession`, `listSessions`, `showSession`, and `listSessionEvents`.
`startSession` persists asynchronous activation intent. Runtime `pi` with
profile `pi-rpc` routes through the active conversation authorization and exact
native Session binding; Codex still requires its private source authority.
`sendTurn`, `showTurn`, and `interruptTurn` use the same runtime-discriminated
family. Pi send/interrupt require active authorization, while durable Pi
history remains readable after authorization loss. Callers can observe running,
recovering, failed, interrupted, or completed state through bounded unary
queries and event cursors. Live attachment remains a later streaming contract.
These methods grant no tools, credentials/provider, workspace mutation, or
release enablement.

`status` carries the node-owned compact process-resource health projection
without giving the SDK process authority. Clients can distinguish healthy,
admission warning/saturation, and cleanup-unknown fencing; inspect exact
active/tracked/watcher and permit counts; and render the bounded next-step
code. The same typed result carries bounded latest-target CPU, RSS/peak RSS,
process, FD, and I/O availability plus advisory declared-budget warnings. The
macOS variant remains explicitly cooperative, source-candidate-only,
not release-qualified, without hard CPU/memory/process enforcement or sampled-
pressure auto-termination.

The macOS live-terminal source candidate exposes exactly 13 methods: `createTerminal`,
`listTerminals`, `showTerminal`, `listTerminalEvents`, `readTerminal`,
controller request/show/acquire/release, `writeTerminalInput`,
`resizeTerminal`, `signalTerminal`, and `closeTerminal`. It accepts no caller
executable, argv, environment, or cwd and supervises no process in the SDK.
Observer attach/check/detach/resync, controller renew, restart, delete, and
mutation reconcile remain unavailable or inert. These browser-safe unary
methods are real-boundary proven but remain blocked, release-disabled source
candidates rather than release-qualified product behavior.

The source-implemented local-v1 orchestration candidate adds
`createOrchestrationRun`, `listOrchestrationRuns`, `showOrchestrationRun`,
`listOrchestrationTasks`, `showOrchestrationTask`,
`showOrchestrationDispatch`,
`checkOrchestrationInbox`, `acknowledgeOrchestrationDelivery`,
`openOrchestrationQuestion`, `replyOrchestrationQuestion`,
`cancelOrchestrationQuestion`, and `settleOrchestrationDispatchTerminal`.
These are bounded unary methods over the same authenticated transport; the SDK
supplies no planner, mailbox queue, worker, resident waiter, lifecycle actor,
database access, process supervision, or caller-selected Message sender. The
node remains the durable authority and all twelve methods remain
blocked, release-disabled candidate behavior. `listOrchestrationRuns` is a
workspace-scoped page of compact Run records. `listOrchestrationTasks` is a
Run-scoped, objective-free Task index. `showOrchestrationTask` is the keyed
read of one full Task, including its objective. `showOrchestrationDispatch`
is the keyed read of the one Run-scoped Dispatch record; it is not a worker
or preamble projection. The CLI may project a compact aggregate for
`createOrchestrationRun`, `showOrchestrationRun`, Question mutations, and
`settleOrchestrationDispatchTerminal`; these SDK methods stay lossless.

The source-implemented `showCurrentContext` query is the transport-neutral SDK
operation behind `maia context show --json`; ordinary use returns the exact
Client projection. The Darwin-only `showAttachedCurrentContext` helper performs
normal discovery, then consumes one exact inherited FD3 credential for one
attached request and wipes it. S1 adds the same explicit one-shot boundary for
`sendAttachedSessionMessage`, `checkAttachedSessionInbox`, and
`acknowledgeAttachedSessionDelivery`; the underlying lossless client methods
are `sendSessionMessage`, `checkSessionInbox`, and
`acknowledgeSessionDelivery`. No helper probes FD3 implicitly, accepts a caller
sender/Workspace, or caches attachment authority. Linux and Windows remain
unsupported, ordinary resolver-disabled node composition refuses the methods,
and all surfaces are release-disabled source candidates.

The source also exposes `sendTurn`, `showTurn`, and `interruptTurn` for the
schema-v6 turn candidate. Those methods are source-implemented SDK candidates,
not release-qualified or enabled product behavior. `interruptTurn` is a
runtime-discriminated release-disabled client candidate: the ordinary
node/SDK/CLI path is callable for an exact active Pi conversation
authorization, while Codex remains limited to its internal test authority. H2
and the current G2 record are source-qualified only for revision
`e7f784b4aa567d19311235d729b047f96c9dfc7c` and its exact bound artifact;
prior records remain exact-artifact historical evidence. Ordinary Darwin-arm64
composition verifies the embedded sibling helper but rejects every process
consumer before native preparation. The exact Codex/Git migrations,
current-source real-Codex lifecycle, and bounded coding-task proofs now pass
only for their named revisions. The methods remain blocked with the owning
node/CLI consumer. A1 still lacks exact npm tarball closure,
integrity/provenance, carried-helper identity, clean installation, and an
explicit release decision. The retained macOS F1/H2 manifest remains
historical exact-artifact evidence; app/DMG qualification belongs to the later
Desktop/native channel.

`@maiaos/sdk/node` implements the first real adapter. Callers may provide an exact
ready endpoint and credential path, or call `connectLocalNode` to resolve the
current profile's private connection descriptor. The adapter then:

- validates transport options and the local-node request/response schemas;
- requires the credential and Unix socket to be owned by the current user,
  private, regular/single-linked where applicable, and inside private
  directories;
- uses `O_NOFOLLOW | O_NONBLOCK` on Unix, rejects non-regular credentials after
  opening, and verifies the descriptor against its current path before sending
  it;
- applies the protocol's one-MiB frame and 4,096-chunk compatibility limits;
- independently bounds each transport instance to eight in-flight requests and
  each complete filesystem/connect/response operation to five seconds;
- fails fast when saturated and destroys the socket on interruption;
- returns generic client-facing transport failures without putting paths or
  credentials in messages.
- validates a bounded, private, no-follow descriptor against its deterministic
  profile location and proves its process identity with an authenticated
  `node.status` call before returning a discovered client.

`connectLocalNode` accepts a standard `AbortSignal`; interruption propagates to
the authenticated identity probe and closes its real socket.

The Node adapter is deliberately a separate export so browser, Expo, and mobile
bundles do not import Node filesystem or socket modules:

```ts
import { createLocalNodeClient } from "@maiaos/sdk";
import { connectLocalNode, createLocalNodeTransport } from "@maiaos/sdk/node";

const client = createLocalNodeClient(
  createLocalNodeTransport({
    credentialPath,
    endpoint: readyRecord.endpoint,
  }),
);

const discovered = await connectLocalNode({ profile: "default" });
console.log(discovered.status.lifecycle);
```

The SDK does not start or stop a daemon implicitly, read node storage, or
supervise runtimes. Runtime probing, session persistence, and terminal
ownership remain node operations; the SDK never spawns Codex or a terminal
itself. OS-service discovery, remote HTTP/WSS, live subscriptions, cursor
helpers beyond the explicit page contracts, and higher-level generated
commands remain later slices. Local discovery is intentionally read/probe-only: desktop remains
the lifecycle owner in the current mode.

ADR-015 accepts a later generated Public operation catalog as the complete
programmatic view of the exact built public node protocol. Named typed methods
remain the normal SDK surface; bounded reflective access will be:

```ts
client.operations.list({ limit, after, query }, options);
client.operations.show({ operationId }, options);
client.operations.invoke({ operationId, input, commandId }, options);
```

These methods are planned and not exported today. Their registry will exclude
CLI presentation, NodeBootstrap, roadmap-only, database, Worker-administration,
provider-internal, and private service operations. Listing or describing an
operation never grants it, and `invoke` must preserve the operation's current
authentication, Capability, Approval, validation, revision, idempotency,
Receipt, cancellation, cursor, and availability behavior.

The accepted TypeScript Notebook kernel receives a short-lived injected
`maia` bridge generated from and conformant with this SDK; cell source does not
import `@maiaos/sdk` or receive a general node credential. External Harnesses may
use this package directly or the CLI. Protocol, SDK, CLI/help, and injected-
bridge catalog digests and fixtures must agree. Notebook schemas, methods, and
the bridge are unimplemented, and cell execution remains blocked until A6/W3
hard containment and the [Notebook product gates](../../services/README.md#execution--portable-notebooks)
pass.

The adapter uses Effect v4 for named effects, typed failures, bracketed file
handles, interruption, the five-second deadline, and fail-fast semaphore
admission. Native Node filesystem and socket calls remain the narrow boundary
because the generic platform filesystem does not expose the numeric
`O_NOFOLLOW` open needed here, and its socket abstraction does not own Windows
named pipes. XState is intentionally absent from one request/response exchange:
there is no durable or user-visible lifecycle topology yet. Connection
supervision, reconnect, and subscription state will introduce the machine when
those states become real.

Tests cover the transport through real Unix sockets or Windows named pipes and
also start the exact built `maia-node` and `maia status` executables from the
node integration suite. The real-filesystem cases include private descriptor
discovery, descriptor mismatch/symlink/size rejection, a no-writer FIFO,
deadline-triggered socket cleanup, cancellation, saturation, and
same-transport permit recovery.

The product sequence and full client expectations are owned by
[canonical roadmap](../../ROADMAP.md). Internal Maia services use
explicit typed ports or authenticated versioned service protocols at their own
boundaries; this product-client SDK is not permission to share private stores.
In-memory tests remain only for transport-neutral client validation. Node
24.19.0 is the sole supported runtime; SDK performance claims require retained
raw evidence from that exact runtime and the documented reference host.

The live-terminal package layout remains labeled predecessor evidence: 23,744
packed bytes, 126,998 unpacked bytes, and 14 entries. That decision's
predecessor was 22,647 packed and 116,746 unpacked bytes; the deltas were
+4.843909% and +8.781457%. The current comparison identity is 17,997 packed
bytes, 85,879 unpacked bytes, and 8 entries. Direct dependencies remain three
and bundled dependencies remain zero. The published pack now omits declaration
maps and JavaScript source maps because both point at unpublished `src/` and
carry no `sourcesContent`; local `dist` still emits them. Types and the public
export surface stay in the tarball. The standalone CLI keeps its linked map.
This decision does not qualify the terminal product, F1, or a release. See the
[current comparison identity](../../services/README.md#benchmarks--sdkcli-collapsed-pack-and-standalone-comparison-identity-approved)
and the
[live-terminal predecessor](../../services/README.md#benchmarks--live-terminal-sdkcli-package-footprint-baseline-decision-approved).

A future device-capability-host SDK role will use credentials, grants, and
transport authority distinct from this product-client surface. It is planned
and not exported today; see
[Device capabilities](../../services/README.md#device-capabilities).
