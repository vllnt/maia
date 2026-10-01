# `@maiaos/node`

## Operator-local presentation candidate

The ordinary dispatcher routes `presentation.catalog.show`,
`presentation.workspace-directory.show`, `presentation.project-list.show` and
`presentation.session-list.show` to the bounded Effect presentation handler.
All require the existing authenticated operator and deny even an empty Invocation
attachment before profile, instance or storage access. Catalog reads need no storage;
directory reads compose the existing container page and real Node instance identity.
Project reads use `container.show`; Session lists verify exact container/Project
revisions and the input membership cursor before and after `session.list`.
Session pagination remains separate from membership pagination. No stale or foreign
Project Session is projected; Session detail keeps its existing read contract.
The protocol admits one exact catalog version/digest and rejects malformed graphs,
resources and additional authority fields. No database migration or new principal,
epoch, Session, provider, action or authorization mechanism is introduced.

Colocated service and dispatcher tests cover early denials and honest failures.
The disposable built-CLI/Node fixture also covers empty/populated cursor pages,
catalog mismatch, credential rejection and scoped cleanup. These are source
candidates, not renderer, multi-client, native-device or release qualification.

## Explicit Agent definition verification foundation

`src/agent/definition-resolver.ts` provides an opt-in Effect layer over at most
32 explicitly supplied protocol definition snapshots. It strictly decodes inputs,
verifies SHA-256 over the protocol canonical UTF-8 encoding, rejects duplicate
key/version identities, and resolves only exact key/version/digest references to
owned, deeply frozen snapshots. Invalid definitions fail with sanitized
`configuration_invalid`, duplicates with `configuration_conflict`, and unavailable
exact references with `resource_not_found`; no fallback occurs. After strict
snapshot and digest verification, the resolver checks each requested operation
against canonical protocol request eligibility. Human-only and unsupported
requests fail with `resource_not_found` and an explicit not-eligible reason.
The same generated eligible catalog applies to every ordinary definition,
including shipped Maia; no role grants or implemented tool exposure follow.

Session creation accepts an optional exact `definitionRef`. The Session request
service checks receipt replay first, then resolves through an explicitly supplied
resolver (an empty catalog when omitted). Schema v31 atomically stores the verified
snapshot in an immutable Session-associated row with the Session, mailbox, event,
and receipt. Public projections expose only `agentDefinitionRef`; private storage
can read the snapshot. Update, delete, and SQLite replacement of an existing
association are rejected; the association has a foreign key to its Session.
Bound Session start fails with `command_not_implemented` before provider selection.
The common worker scheduling boundary also rejects bound launch and recovery,
so neither can inherit the unbound Pi toolset. That boundary now consumes
`src/agent/permission-preflight.ts`: it reads the durable Session, rejects a
mismatched activation Session/Workspace, and captures an immutable exact definition
reference and Session/Workspace revisions in the strict protocol denial record.
The record always has no granted operations and reason
`explicit_agent_grant_unavailable`; no positive permission variant exists.
This is a denial-only preflight, not grant issuance, authorization resolution,
a worker dispatch channel, or scoped tool enforcement. Process integration
permits and requested operations are not substituted for Agent grants. No caller
grant input, new ledger, provider admission, or bound runtime is enabled.
Runtime policy, operation-to-tool grants, and default Maia provisioning remain
unimplemented; requested operations
are never effective permissions. No filesystem discovery or source/Skill
resolution is added.

Ordinary Node composition supplies the explicit shipped catalog from
`src/agent/shipped-definitions.ts` through `AgentDefinitionResolver.layer`.
`RunDesktopNodeOptions.definitions` replaces it entirely, including an explicitly
empty resolver; catalogs are never merged. Direct Session request composition
still defaults to an empty catalog. Public callers supply only an exact reference,
never a catalog body. Unknown versions and digests fail without fallback.

The shipped ordinary personal assistant is `maia`, version `1`, digest
`sha256:0cfc89f22902876493b42818d1c6ac07d45f8884cb5ddb21a97d6a6b4eea579c`.
Its `maia-core/1` provenance digest hashes exactly the prompt's UTF-8 bytes;
this identifies bundled source data, not a source-discovery resolver. The
snapshot digest hashes the protocol canonical encoding and is verified by the
same resolver as any other definition. CLI callers can explicitly bind it with
`--agent-definition maia --agent-definition-version 1 --agent-definition-digest` followed by
that full digest on `session create` (alongside the ordinary required inputs).
No catalog listing operation, automatic Session creation, default association,
install/read/connect mutation, or privilege is added. Unbound Sessions retain
their existing behavior.

Maia requests only `session.list`, `session.show`, `turn.show`, and
`voice.managed-turn.preview` for future reviewed adapters. It requests neither
confirmation nor raw turn dispatch. These are requested operations, not grants;
bound activation remains `command_not_implemented`. Its shared plain prompt is
not the voice orchestrator's adapter-specific prompt. `skillRefs` is honestly
empty until the common Skill source/resolution foundation exists.

Source tests use real disposable SQLite to verify exact-reference rejection
without journal writes, immutable association persistence after close/reopen,
receipt replay without the catalog, conflicting-reference rejection, and bound
launch/recovery denial. Repository and worker boundaries are deterministic test
services, not live-provider qualification. The shipped-definition integration
test runs the actual built CLI against ordinary built Node with a disposable
profile and isolated home. It verifies explicit Maia binding, public Session
show, restart persistence, and duplicate command replay. The process-resource
layer uses the existing cooperative test fixture; no provider is activated.
Default canonical runtime and release qualification remain separate work.

## Staged grant-enforced worker read receiver

`src/agent/worker-operation-receiver.ts` consumes the private protocol candidate
through an explicitly scoped Node receiver and the existing permission database
operations. It supports only target-free `session.show`, derives the target from
a detached trusted Node binding, and reloads the durable grant, immutable
snapshot/digest, Session and Workspace revisions before the public projection.
Missing grants, wrong bindings, unsupported operations and stale state fail
closed. It uses the grant's stored actor indirectly through its issuance record;
no request selects an actor. Grant revocation has no supported state or operation
yet; malformed persisted variants fail strict decoding, never become grants.

One immediate request permit prevents a receiver queue. Caller cancellation and
owner closure interrupt pending database work; owner closure fences new calls and
waits for the admitted request to release its permit. Requests are at most 1 KiB,
responses at most 64 KiB. SQLite validation and projection run synchronously under
the database semaphore, without an intervening Effect yield. Tests consume the
receiver against real disposable SQLite and deterministic gated database work.

The managed process transport now accepts these strict private request records
through its existing bounded NDJSON stdout reader. An optional Node-private
`readAuthority` at worker acquisition must match the process's exact Session and
Workspace before launch; its detached binding creates the scoped receiver.
Without that authority, operation records fail the worker transport. Replies use
the same owned stdin, serialized against ordinary commands and chunked at 16 KiB.
One read is consumed at a time, with no added request queue. A non-renewable
five-second deadline covers storage and reply writes; process failure and owner
closure interrupt pending work and fence later requests. Clean stdout EOF also
fails the transport after decoder finalization, without waiting for process exit;
truncated final records retain their framing error. Invalid/stale requests
fail the transport rather than expose storage errors in a new response contract.
The existing process output-buffer ceiling remains 1 MiB; the 1 KiB request and
64 KiB response limits do not claim a tighter total parser allocation bound.

This is a connected Node-side transport candidate, not enabled Agent tooling.
Ordinary composition supplies no read authority, and the current managed Pi
factory neither emits these private requests nor consumes their replies. No Pi
tool is registered. Existing grant revision rules still require an idle Session;
activation-compatible fencing, revocation, worker-side tool projection and a
fully ambient-tool-free factory remain prerequisites. Bound launch stays disabled.
Deterministic Effect tests consume the actual acquisition/decoder/router with an
owned-process fixture and real disposable SQLite; they verify grant/scope reload,
wrong-owner/target rejection, ordinary event compatibility, exact deadlines,
exit/owner cancellation and cleanup. Gated stdin tests additionally verify blocked
reply interruption and ordinary-command serialization, including expiry after
storage consumes part of the same deadline. The current bounded `session.show`
projection fits one 16 KiB chunk; these tests do not qualify multi-chunk replies.
This is not native-process, built-worker,
provider or release qualification. No CLI/shell bridge, new credential, public
HTTP authority path or dependency was added.

## Managed voice turn commit

`src/voice/application.test.ts` exercises public managed voice preview/confirm
handlers through the real managed-Pi scheduler into disposable SQLite, then
reads completed output through `turn.show`. It verifies one prompt dispatch,
ordered turn journal events, duplicate confirmation, and receipt recovery after
preview expiry. Worker responses and credential leases are deterministic test
fixtures; Session activation and repository revalidation are fixture setup.
This is not built-Node transport, native Desktop, process-containment, or live
provider qualification.

The public release-disabled `voice.managed-turn.preview` and
`voice.managed-turn.confirm` operations now route through the live orchestrator
and public SDK. Their strict protocol inputs bind the Node-issued scope/prompt
digest, exact Project and Session/revision, tool-call ID, utterance and preview
proof references; actor, command identity and expiry remain Node-derived.
Confirmation returns the original queued `turn.send` result/receipt and wakes
the existing scheduler, including receipt replay. Missing orchestrator authority
fails closed, without falling back to the external Pi relay. Neither operation
is a model tool; CLI, Desktop allowlist/UI and model `ask` integration remain
pending. External relay identities and behavior are unchanged.

## Additive Workspace containers (source candidate)

Schema v35 adds user-facing Workspace containers separately from execution
Workspaces. Each historical Project receives `container_` plus its original
`project_` suffix, with its Project name and timestamps. Empty databases receive
no default container. The checksummed migration adds tables and a guarded,
indexed `projects.container_id`; malformed historical IDs roll the transaction
back. Existing execution tables, identifiers, Git identities, and receipt/event
JSON stay unchanged. Registration inserts its one-to-one container through the
same container writer inside the existing Project transaction; its wire result
and Session contracts remain unchanged.

The existing Project/Workspace authority handles `container.list`,
`container.show`, `container.create.preview`, `container.create.confirm`,
`container.rename.preview`, and `container.rename.confirm`. Reads return bounded
pages with signed cursors bound to actor, operation, exact scope, and current
collection state. Node lazily retains one private cursor-signing key in storage
metadata. Names may repeat; rename changes only the container label.

Private previews expire after 30 seconds and have a global 256-row ceiling;
new previews reclaim expired rows. A preview writes no container, event, or
receipt. Confirmation checks normalized input, actor, exact target, revision,
proof, and expiry, then consumes the proof with the mutation and ordinary
journal receipt in one transaction. Exact command replay reconciles the receipt
before proof lookup, including after expiry or later renames. Changed command
bindings fail closed. Proofs never appear in receipts or events.

This Node-only slice does not add CLI/Desktop exposure, Project insertion into
empty user-created containers, repository-free execution, or Project-scoped
Session creation. Disposable SQLite tests cover migration rollback/preservation,
registration compatibility, proof failures, replay, CAS, and bounded reads and
previews. No live profile migration, restart, or release qualification is claimed.

## Confirmed Project metadata (source candidate)

Schema v36 adds only a bounded private Project-preview table; v35 and earlier
migration SQL/checksums remain unchanged. The four `project.create.*` and
`project.rename.*` operations now route through the existing Project/Workspace
Effect database authority. Registration and confirmed metadata creation share
one Project-row writer. Metadata creation inserts no repository, directory,
checkout, execution Workspace, Session, or active selection.

Create consumes a 30-second actor/input/target-bound proof and atomically advances
the selected container revision with Project insertion and a Project receipt.
Rename checks exact membership and advances only the Project revision. Preview
retention is globally capped at 256 entries and expired entries are reclaimed on
new previews. Exact command replay checks the private command binding before
looking up consumed or expired proofs and returns the original Project result.
Proofs are not retained in journal payloads. Parent collection cursors invalidate
on insertion; membership cursors also invalidate on Project rename.

CLI handoff: use public SDK `projectCreatePreview`, `projectCreateConfirm`,
`projectRenamePreview`, and `projectRenameConfirm`. Creation takes command ID,
selected container ID/current revision and name; confirmation repeats normalized
preview inputs plus digest/proof, without a caller-selected Project ID. Rename
also requires exact Project ID/current Project revision. Show the normalized
name and exact selected scope before explicit confirmation; never infer approval,
retry with a new command ID, or describe metadata-only Projects as Session-ready.
`project.show` returns an empty repository list for these Projects. Existing
`project.register` and Session/Git authorization remain unchanged. CLI parsing,
help/inventory, real SDK transport checks, and Desktop exposure remain follow-up;
release gates and repository-free execution are not enabled by these handlers.

## External interactions (source candidate)

The five human-only `interaction.create/list/show/respond/cancel` operations now
route through the existing authenticated operator context and NodeDatabase Effect
service. Invocation attachments are rejected before storage or identity services
are touched; an `external-cli` origin label never authenticates a sender. Creation
requires an exact existing idle Session, its Project and expected Session revision.
It neither creates nor starts a Session. Later answers/cancellation revalidate
scope and actor without requiring the Session to remain idle.

Additive schema v37 supplies immutable creation rows and one immutable terminal
answer/cancellation row per interaction. Creation rows bind exact existing
Session/Project scope and exclude answer/responder/digest fields. Resolution rows
bind the same actor and a time before expiry; cancellation stores no answer.
Updates, deletes and SQLite replacement collisions are rejected. Existing rows,
IDs, receipts, events and earlier migration checksums are preserved. Verification
uses disposable SQLite, including real file close/reopen and a reproduced
replacement loophole without the sequence fence and rejection with it.

The current 512 MiB storage policy permits eight effective-pending questions and
128 retained interactions per Session, with 512 retained across the profile.
Expiry frees pending capacity, not retained history. Full budgets reject creation
without deleting history. Lists fetch at most 101 candidate rows, stop at 64 KiB
encoded output and return an HMAC cursor bound to actor, scope, filter and collection
snapshot. Creation, resolution or relevant clock expiry invalidates an old cursor.
Empty reads do not initialize cursor keys; reads write no receipts or revisions.

Creation/answer/cancellation use the shared journal and atomic transaction/CAS.
Same command ID and input replay the original receipt/projection, including after
expiry or reopening SQLite; changed input conflicts. Only authorized show/respond
results contain answers. Persisted receipts, events, create/list/cancel results
exclude answers. No answer authorizes an operation, grants permission or wakes a
Session; `activationId` remains null and `wakeDisposition` remains `record-only`.

Source tests cover storage and control routing. Built transport/native dogfood and
independent review remain required; this is not release qualification. See the
[source contract](../../packages/protocol/src/interaction/README.md).

## Internal storage boundary

Schema v30 adds managed-preview metadata and exact consumed-receipt binding;
it preserves the legacy Pi relay reservation. Node-private
`dispatchManagedVoiceTurn` consumes matching confirmation inside the existing
turn-send transaction, returning one queued turn and its ordinary receipt.
Exact response-loss recovery returns the existing receipt after expiry without
new mutation. Unconfirmed previews cannot use direct `turn.send` to bypass the
reservation. Tests use disposable SQLite, not real profile databases.

The Node orchestrator's internal `confirmManagedTurn` validates the same issued
context, fixed actor, expiry, and current Workspace as preparation, then calls
this atomic storage operation. Live composition supplies the existing managed Pi
runtime; the shared turn-request wakeup path wakes its existing queued-turn
scheduler on both new and duplicate receipts, including recovery after a lost
wakeup. It does not activate a Session or introduce a worker execution loop.
Expired contexts fail closed at this orchestrator boundary even though storage
can reconcile an exact consumed receipt after expiry. No public protocol/SDK/UI
exposure, native allowlist change, or release qualification is added. Previews continue to report
`turnSendSupported: false` until that complete operation slice exists.

## Staged launcher metadata authority

`bootstrap-launcher-authority.ts` supplies an internal Effect layer for one exact
trusted startup profile and fixed Node epoch. POSIX UID and no-follow metadata
must identify a directory with mode 0700; real path, device, inode, UID, and mode
are bound initially and rechecked around each SQLite ownership read and ID
reservation. The borrowed commit store validates the full staged aggregate;
missing DDL is unavailable, malformed ownership is inconsistent, never unowned.
IDs use injected crypto-random UUIDs with existing Node prefixes (there is no
shared `NodeIds` service in this checkout). Windows fails closed.

This is a metadata guard, not an acquired-lock capability or live launcher.
Disposable tests construct it after acquiring the existing process-owned profile
lock and hold that scope throughout. Future startup composition must do the same;
the adapter does not reacquire a running process's lock. It certifies neither
ancestor privacy nor freedom from same-account mutation between samples. No live
migration, startup wiring, keys, public operation, or release qualification exists.

## Staged internal first-owner commit

`src/team-workspace/bootstrap-commit-store.ts` borrows a Node-owned SQLite
connection through an Effect service. Its opt-in DDL is not in live migrations.
One explicit revision-zero singleton becomes revision one with a strict versioned
JSON identity/membership snapshot, exact prepared intent, owner binding, and
internal commit record. It issues no credentials and writes no public receipt or
domain event. Full registered receipt/event integration remains deferred; this
record is not the prototype public apply result and is not available through
`receipt.get`. Device expiry is an explicit trusted policy input, not a generated
credential or an inferred lifetime. Node epoch and local-owner authentication kind
are preserved in the prepared preview; memberships use exact composite IDs.

Disposable real-SQLite tests cover rollback on a trigger's failed insert,
separate-connection Effect contenders, close/reopen exact replay, conflicts,
expiry, and malformed/missing persisted state. These contenders run on one JS
thread, not simultaneously blocked native writers. The injected Effect clock is
sampled after `BEGIN IMMEDIATE` acquires its lock. Future trusted composition must
hold the same exclusive profile-ownership critical section from OS/profile and
confirmation revalidation through commit; prepared data is not authority.
`bootstrap-composition.integration.test.ts` composes preview consumption, private
owner/epoch revalidation, and this commit against disposable SQLite while holding
the existing process-owned instance lock in one parent Effect scope. The reader's
child scope closes on success and rejection without releasing that lock. Tests
use the native UID/lstat/random-ID metadata layer with exact startup profile/epoch,
an owned Node Readable byte/EOF fixture, and fresh SQLite-backed ownership reads.
They cover strict-frame rejection, wrong approval, expiry, chmod/rename between
preview and consume, post-consume chmod rejection, trigger rollback, and a fresh
preview rejecting committed ownership. Reader/lock cleanup is checked; inherited
TTY/FD3 provenance and a live launcher are not. Device expiry remains test policy,
not a product lifetime default.

The actual `InstanceLock` capability is process-lifetime acquire/release, not an
exclusive OS-metadata mutation guard. No new application service or ownership flag
is introduced: the composition remains test-only until a trusted launcher can own
the same profile resource and supply metadata-stable authority through commit.
Store-level duplicate records do not provide application response-loss recovery;
consume is one-shot and the internal record is not a public receipt.
No live composition, real-profile migration, public operation, SDK, CLI, launcher,
receipt recovery, or release qualification is added by this staged store.

## Internal first-owner preview prototype

`src/team-workspace/bootstrap-preview.ts` implements an unregistered, scoped
Node preview store: strict module-local protocol input, Node-reserved IDs,
v1 sorted-key SHA-256 intent binding (including preview ID), a fixed two-minute
Effect-clock deadline, and one pending preview. Initial authority acquisition and
whole preview creation each have that same fixed two-minute bound; initial
acquisition times out as `bootstrap_authority_unavailable`, creation as
`bootstrap_preview_expired`. Preview expiry starts before its first authority
read. Timed-out or interrupted preview creation releases admission without
permanently invalidating the store. Expiry is also checked before publication
and on operations; there is no expiry worker. Preview and consume share one
fail-fast semaphore permit: contention returns `idempotency_conflict` without
queuing work or invalidating an active consume. Ownership or profile/epoch changes observed on a
request invalidate the instance; scope closure drops pending material. Restart
creates a fresh store. No durable state, receipt, credential, or owner is created.

The injected `BootstrapLauncherAuthority` is a trusted composition port, not
proof that ownership was verified. The staged metadata adapter above implements OS/profile revalidation and ID
reservation; exclusive per-profile launcher composition, confirmation
channel ownership, public atomic apply, and receipt recovery remain
unimplemented. Internal `consume` integrates the injected confirmation reader
under the preview semaphore and permanently invalidates the service on every
admitted attempt, including failure or interruption. It accepts strict prototype
apply input, checks exact intent and digest, and bounds confirmation
and authority revalidation by the remaining preview TTL. The reader's enclosing
scope owns channel closure. Successful consumption returns copied prepared data
only, not a receipt or authority token. A future database commit must revalidate
the same owner state and compare-and-set revision zero atomically; preparation
does not establish commit atomicity. There is no bearer fallback or real-home read. The internal
result uses the exact module-local protocol preview type, with no special partial
shape or secret token. Inherited confirmation evidence remains Node-private. Public protocol/SDK/CLI registration
must wait for a complete apply slice; this is not a callable bootstrap feature.

The Maia node is the local durable authority. It owns SQLite state, the authenticated loopback HTTP/WebSocket API, operation validation, event order, receipts, projections, process ownership, and restart reconciliation.

Ordinary Desktop startup composes only the authenticated HTTP/WebSocket listener.
Its operation and lifecycle-control requests share the transport-neutral request
executor and preserve the Node API's reserved control admission. The retired
local-IPC server implementation, profile-location utility package, and public SDK
compatibility exports remain temporarily for separately scoped removal, but the
published startup path no longer acquires that service or creates either legacy
IPC endpoint.

`maia-node --desktop --profile <name>` selects the existing runtime storage
profile. Omitting `--profile` preserves `default`. Names contain 1–64 ASCII
characters, start with a letter or digit, and otherwise allow letters, digits,
`.`, `_`, and `-`. Duplicate, missing, or malformed profile options fail before
startup; help and version do not accept this option. This selects profile-owned
runtime/state/observability paths, not a configuration profile or Session runtime.
It changes no default roots, transport policy, authentication, or listener mode.

The built-profile isolation integration test runs the ordinary built
`dist/bin/maia-node.mjs --desktop --profile` entry for two concurrent profiles.
It uses the existing test-mode runtime-root override in a disposable directory,
not an alternate application composition or mocked listener. On macOS with
Node 24.19.0, it verifies separate identities, descriptors, credentials, locks,
SQLite files, and telemetry; asserts that neither legacy IPC endpoint is created;
rejects a foreign profile credential through the public SDK; and confirms survivor
health plus orderly exit and transient-resource cleanup. Read-only SQLite integrity checks pass after shutdown. The stopped
profile's database is compared after its own WAL checkpoint, not against its
pre-shutdown file bytes. This is a local built-artifact check, not configuration
consumer binding, crash recovery, Windows/native UI, real-provider, clean-install,
or release qualification.

A genuinely empty schema-v0 database uses the direct 14-statement schema-v14
route only inside the migration transaction and only while all four rebuilt
source tables remain empty. Existing databases and batches populated by a
migration hook retain the historical 27-statement route. Both routes record the
historical schema-v14 checksum and produce byte-identical schema through v29.

This README records implemented and source-candidate behavior. The normative
target is split between the
[Node architecture](../../docs/maia-node/architecture.md), the
[shared contracts](../../docs/reference/contracts.md), and the
[operations, recovery, and observability contract](../../docs/operations.md).

The target Node is the single streaming server for every authorized Agent,
Swarm, Node, provider, voice, A2A, security, and storage observation. Workers do
not serve clients. Authoritative events are replayed from the transaction/outbox
path; bounded diagnostic batches are coalesced with explicit gap evidence.
Shared logical partitions, processor checkpoints, and broker fan-out let one
aggregate subscription follow many Projects and Sessions without increasing
worker emissions.

The implemented Node API binds only to `127.0.0.1`, accepts the exact bound
Host authority, and exposes versioned operation and observation paths. It
rejects browser Origin and ambient-credential requests, authenticates before
reading bounded bodies, and publishes an owner-private discovery descriptor.
Semaphore-owned admission releases only acquired permits. The five-second
body-read deadline applies before dispatch; handlers retain their own
interruption and reconciliation semantics without transport-wide masking of
scoped shutdown. Observation failure frames preserve subscription identity and
sequence. Cursor scope digests use sorted JSON tuples so delimiter-containing
identifiers cannot alias different exact scopes. Scope order is immaterial;
changing a scope, signed identity/policy claim, or signing key requires a reset.
Replay starts strictly after the signed event cursor and omits unmatched
aggregate events and private journal payloads. Cursors from the earlier
delimiter-based source candidate are not reinterpreted; clients must resnapshot.
Reachability does not replace Maia authentication or authorization.

Invalid or missing WebSocket subscriptions now close without an observation data
frame. The earlier error path fabricated correlation and stream identifiers
before a validated subscription existed. Malformed JSON, schema-invalid input
(even with a plausible message ID), binary subscriptions, and the five-second
subscription deadline retain their existing protocol close code and finite
reason, but no longer invent a stream, scope, sequence, or retryability claim.
A valid subscription with a wrong bearer still closes without a data frame or
storage read. Typed authenticated subscription errors retain their actual
correlation, stream identity, and next sequence.

The pre-subscription and authentication-rejection tests observe zero data frames
and storage reads, including a peer that receives close but withholds
acknowledgement. The existing one-second close deadline remains pending at 999
milliseconds and terminates that peer at 1000; all eight observation permits can
then be reused by fresh authenticated subscriptions. This is source
listener/Effect-clock evidence, not actual process exit, native pressure, total
resource bounds or release and security acceptance. The legacy IPC implementation
and its package have been removed; ordinary Desktop startup uses HTTP/WebSocket.

Unexpected database-port defects, failing read finalizers, and self-interruption
follow the existing observation cleanup rather than typed terminal-error
handling. Six native-loopback cases cover snapshot and event-page reads, with
twenty sequential failures each alongside seven healthy subscriptions. Snapshot
failure sends no data; page failure leaves only the initial correlated,
nonterminal snapshot at sequence zero. No error/gap frame, extra recovery read,
or WebSocket close frame is observed. The client reports abnormal close 1006;
that code is not sent on the wire.

Each case reuses the failed subscription's slot, refills the eight-permit budget,
and verifies healthy peer pongs and a later HTTP request without advancing the
Effect test clock. No production change was needed. These are injected-port
failure and transport-ownership tests, not real SQLite corruption, durable
checkpoint delivery, successful application cleanup, parser/resource totals,
sustained-flood fairness, or release qualification.

Fragmented initial subscriptions retain that same non-renewable five-second
deadline. Native-loopback tests interleave partial data, an empty continuation,
and ping/pong exchanges through 4999 milliseconds. No observation data or storage
read occurs before message completion. Completing a valid text subscription of
exactly 256 KiB at 4999 milliseconds produces its correlated snapshot and
cancels the initial deadline. Leaving it unfinished closes at 5000 milliseconds;
withholding the close reply then retains the separate one-second cleanup grace.

The native payload ceiling counts bytes across fragments: one additional byte
is rejected with close code 1009 even without the final fragment. A truncated
UTF-8 sequence split across fragments is rejected with 1007 at completion, while
a complete binary subscription receives the application's `frame_invalid` close.
These failures send no observation data and perform no subscription storage
reads. All cases recover the occupied slot without disrupting seven other
subscribers. The fixture sends at most four data fragments and 256 KiB plus one
byte per attempted subscription. This qualifies finite fragmentation/deadline
behavior, not fragment-count, inbound CPU, parser or total memory bounds, flood
fairness, built-process parity, or release acceptance.

Separate Node 24.19.0 / `ws` 8.21.2 tests qualify the native per-message default
of 16,384 data fragments using less than 1 KiB of application payload. Empty
continuations count; interleaved ping/pong controls do not. A final fragment at
that exact limit and 4999 milliseconds produces the correlated snapshot, cancels
the admission deadline, and resets the native counter for another message. An
empty, non-final fragment 16,385 instead closes with native code 1008 and an empty
reason, without observation data or subscription reads. Leaving 16,384 fragments
unfinished reaches the application's five-second deadline with the distinct
`deadline_exceeded` reason and one-second unacknowledged-close grace.

Each case recovers its occupied observation slot, retains the eight-permit cap,
and leaves seven other subscribers responsive to barrier pings after the trial.
The fragment-count limit is an observed dependency default, not a new Maia
protocol option. These finite tests do not qualify the native buffered-chunk
limit, total parser memory/CPU, sustained-flood fairness, process parity, or
release readiness. Production behavior is unchanged.

The disabled-extension boundary has separate native-loopback coverage. Each
reserved bit (RSV1, RSV2, RSV3) is set on an otherwise valid, masked initial text
subscription smaller than 1 KiB, alongside an explicit `permessage-deflate`
extension offer. Twelve sequential connections per bit receive an HTTP 101
response without an accepted extension, then native close code 1002 with an
empty reason and no observation data or subscription reads. A fresh ordinary
client negotiates no extension and obtains its snapshot; the eight-permit cap
and seven other subscribers' pongs remain intact without advancing test time.

The first raw-peer probe failed on `ECONNRESET`. The fixture now distinguishes
TCP reset from orderly EOF while still requiring the actual complete WebSocket
close bytes; existing application-level early-input cases still require EOF.
These finite reserved-bit tests do not feed compressed payloads or qualify
consistent TCP termination, decompression cost, parser heap/CPU bounds, flood
fairness, process parity, or security/release readiness. Production settings and
behavior remain unchanged.

A separate scoped native-receiver fixture obtains the server defaults without
opening a listener. It observes a 262,144 buffered-input-chunk default, distinct
from the fragment counter. With Maia's 256 KiB payload ceiling, two maximum-size
text frames assembled from 64-byte chunks each finish and reset the buffered
counters. An incomplete frame holds 262,143 one-byte chunks without delivering a
message; scope exit destroys and closes the receiver. Synthetic empty receiver
writes instead reach 262,144 chunks with zero buffered payload bytes, and the
next byte fails with `WS_ERR_TOO_MANY_BUFFERED_PARTS`. A declared frame one byte
above the payload ceiling fails with `WS_ERR_UNSUPPORTED_MESSAGE_LENGTH` before
its payload is fed. No production limit or behavior changed.

Empty receiver writes are not empty WebSocket fragments or TCP segmentation
evidence. Follow-up probes isolated maximum-frame completion from one-byte
chunks using flushed phase markers. Outside Vitest, a scoped Node 24.19.0 probe
fed 262,143 bytes, completed the final native write, verified the exact decoded
256 KiB text and reset counters, and observed receiver/server scope cleanup.
That final synchronous write took about 4.43 seconds on this host in one run;
this observation is not a CPU or latency bound. A one-frame Vitest probe with
the same asserted limits completed feeding and pre-write checks but did not
return from the final native write before its 20-second process ceiling.

The runner-dependent difference remains unexplained; it does not establish a
production defect. The hanging one-byte completion case is not retained in the
regression suite. A synchronous native write cannot be preempted by the fixture's
Effect timeout, so the external process ceiling remains a separate diagnostic
safeguard, not a production parser deadline. These receiver tests do not
establish observation admission/deadlines, wire-reachable chunk overflow,
buffer reclamation, parser CPU/heap or kernel bounds, flood fairness, process
parity, or release readiness. Production behavior remains unchanged.

The source observation handler consumes one initial subscription. Additional
application messages are currently ignored, not supported as live subscription
updates or operation requests. Bounded loopback tests send five extra messages:
a different valid subscription, a wrong-bearer subscription with a forged
cursor, a shutdown envelope, a binary operation envelope, and malformed JSON.
They arrive back-to-back after the initial subscription, during a gated snapshot,
or during a gated event read. A following ping/pong exchange confirms input
progress without relying on a sleep. The original correlation, stream, scope
digest, batch size, filtered records, checkpoint progression, and terminal
sequence remain unchanged, and the test executor receives no calls.

Seven other observations remain responsive while an excess upgrade is rejected.
After the original stream's injected storage failure closes its connection, a
fresh subscription uses the released slot and selects a different scope with a
new stream identity. These are finite-input identity and admission-isolation
checks with a deterministic journal, not durable replay, reauthentication, flood
fairness, inbound CPU/parser or total memory bounds, or release qualification.
Native WebSocket frame validation and control handling remain separate boundaries;
ignoring application data does not make unlimited incoming traffic safe.

A separate raw-loopback fixture co-writes the HTTP upgrade and one or two small
masked WebSocket frames. Valid initial input produces exactly one snapshot and
an injected terminal storage error with the original identity and batch limit;
a second subscription cannot replace it. Malformed JSON, binary input, or a
wrong bearer in the first message cannot be rescued by a following valid
subscription: these close without observation data or storage access. A leading
ping is echoed while the journal read is gated on receipt of that pong. The
fixture acknowledges the close and verifies admission reuse beside seven other
pending connections, with an 8 KiB response capture cap.

This exercises early input timing, not a supported client handshake shortcut:
clients must still wait for the upgrade response. TCP segmentation is not
controlled, so one test write does not prove which bytes Node placed in its
upgrade `head`. The initial ungated ping test raced its injected terminal failure
against the queued pong; it did not establish a lost initial message or a
production defect. No parser/flood resource bound or process qualification is
claimed.

Listener shutdown stops new TCP admission and shares one seven-second grace
budget between native HTTP closure and the existing request FiberSet becoming
empty. Disconnected callers do not shorten it. Cooperative requests can finish;
a stalled handler or unresponsive WebSocket peer is force-closed after that
grace period, then its scoped work is interrupted. Existing transport deadlines can close a peer
earlier; shutdown does not renew a pending write's deadline. Incomplete HTTP bodies still expire at their
pre-dispatch deadline without execution. Deterministic-clock loopback tests
cover these cases; built-process shutdown qualification remains separate.

Forced transport closure is not full resource-cleanup completion. Separate tests
gate a handler's uninterruptible Effect finalizer after the seven-second force
boundary. With either a connected or locally cancelled caller, new connections
are refused while the listener resource scope remains unfinished for another
30 seconds of Effect test time. Releasing the finalizer completes that scope;
cleanup finishes once and the force callback runs once. Fixture failure paths
release both handler and cleanup gates.

Injected force-callback defects and self-interruption previously skipped native
socket destruction: a connected request stayed pending behind the gated handler
finalizer. Force notification and socket destruction now run concurrently,
with their Effect exits captured independently and the existing two-second
native-close wait preserved. Worker teardown starts only after both settle;
callback, native-close, and worker-teardown failure causes are combined without
replacing the original force failure. The connected/cancelled matrix
covers successful, defective, and self-interrupted force callbacks. Native close
no longer waits for that handler finalizer, while listener-scope settlement still
does. Releasing cleanup preserves the original force defect or interruption as
a failed scope result, rather than a successful-close marker. A successful force
callback closes successfully only when the forced worker teardown has no defect.
No force retry or replacement error is added.

Further connected/cancelled cases release the gated handler finalizer into a
defect or self-interruption and capture its failed Effect exit independently.
Native disconnection, refused admission, the 30-second unfinished-scope fence,
and post-settlement Invocation-buffer wiping remain intact. The force callback
and finalizer attempt each run once. Previously, a successful force callback
allowed listener scope success despite a handler-finalizer defect because
FiberSet cleanup awaited workers without rethrowing their failures.

Forced worker teardown now synchronously closes callback admission before
explicitly interrupting and awaiting the FiberSet. It retains only the first
defect observed after that teardown begins. Deterministic worker tests verify
that callbacks arriving during gated cleanup or after teardown cannot start
new work, while pre-force defects remain isolated. It propagates
that original defect after cleanup, combining it with any force-callback failure
rather than replacing either cause. Ordinary request/observation failures before
forced worker teardown remain isolated. This bounded evidence does not collect
all worker failures or distinguish a late handler defect from a finalizer defect.
Expected cancellation is not an error: a finalizer that only self-interrupts is
indistinguishable here from forced interruption and still permits scope success
when the force callback succeeds. Failures before forced worker teardown,
typed worker failures, and arbitrary finalizer completion remain outside this
repair; scope success is not a universal cleanup-success attestation.

Additional gated-callback cases show that a stalled force notification no longer
blocks native socket closure after the seven-second grace period. Connected
requests disconnect and new connections are refused while the callback remains
held for another 30 seconds of Effect test time. Worker interruption and listener
scope completion still wait for callback settlement. Releasing the callback
into success or a defect then starts the independently gated worker cleanup;
its finalizer runs once and Invocation bytes are wiped only after cleanup.
Cancelled-caller controls preserve the same ownership and outcome rules.

These are injected-callback/listener tests, not full production-resource failure
propagation or actual process exit. A stalled force Effect can still prevent
worker teardown and scope completion; no new timeout abandons that owned
callback. Concurrency does not protect against a callback blocking the JavaScript
thread synchronously.

The shutdown tests also retain the exact decoded mutable buffer forwarded with
a synthetic 32-byte Invocation attachment. Its bytes remain intact through
cooperative work at six seconds and, for both connected and cancelled callers,
through forced socket closure and the finalizer's additional 30-second hold.
They are still intact inside that finalizer just before it returns. After the
listener scope finishes, the same buffer contains only zeros; the separately
allocated fixture input remains unchanged. The cooperative HTTP response does
not echo either fixture credential.

This checks the lifetime and wiping of one decoded copy, not raw HTTP headers,
JavaScript strings, native/OS copies, or process-wide secure erasure. The fixture
executor accepts the attachment only to inspect its buffer; this is not
Invocation authorization evidence or a credential-policy change. Decoded-buffer
handling is unchanged.

These shutdown tests verify that unfinished cleanup is not reported as scope
completion; they do not bound arbitrary finalizers. The seven-second grace and two-second forced
native-close wait do not establish a nine-second total shutdown bound. Stalled
or failed production-resource finalizers and actual process exit remain
unqualified; these tests do not add a timeout that abandons owned cleanup.

Source-composition tests also send public SDK requests through the real request
executor and listener with the existing Node lifecycle machine. The SDK receives
an accepted shutdown response, and listener cleanup finishes without force when
idle. With all six executor-owned ordinary permits occupied, an extra ordinary
request receives `saturated`, but status and shutdown still work. Wrong bearer
and disallowed Invocation-attachment credentials cannot initiate shutdown.
Pre-body bearer rejection has no correlation ID. The SDK preserves a validated
HTTP 401 `authentication_failed` from the exact requested URL as `remote_error`
without inventing correlation; the correlated attachment rejection retains the
same remote error code. Neither error is an operation receipt. New connections
fail once drain starts. All six admitted handlers can finish at 6999 milliseconds
without force; otherwise the seven-second deadline invokes force once and
interrupts them. This holds for connected callers and for SDK caller fibers
cancelled before shutdown. The latter regressions previously reached stopped
before the grace interval: native HTTP closure alone had allowed scope cleanup
to interrupt still-owned handlers. Shutdown now awaits the existing FiberSet
within the same deadline, not a renewed budget after native close.
These tests use source Node modules and the workspace SDK build. Status data,
ordinary handlers, and outer stop supervision are fixtures, not full application
or process-lifecycle evidence. Desktop admission, built-process parity, actual
production-process exit, and cleanup of production resources remain unqualified.

A separate `node-api-process.test-support.ts` entry qualifies natural exit for a
fresh source-bundled fixture outside Vitest. It composes the real listener and
request executor with fixture journal/handler ports and the public SDK. An active
observation receives its snapshot and enters a gated page read before shutdown.
The idle mode completes a read and acknowledged SDK shutdown without force. The
forced mode cancels the caller of a gated ordinary handler, verifies that handler
ownership remains, then performs acknowledged SDK shutdown. After the existing
seven-second grace, one force callback runs and the handler is interrupted.
Both modes observe the real server-shutdown WebSocket close, page-read
interruption, a failed post-close SDK request, and completed listener scope.

Two independent Node 24.19.0 processes emitted the completion marker and exited
with code zero without a harness signal or explicit success `process.exit`.
The official `NodeRuntime` success teardown leaves Node to exit naturally.
Observed shutdown-to-check durations were 8.27 ms and 7008.55 ms in these runs;
they are measurements, not latency bounds. The external 20-second/1 GiB process
ceilings are fixture safeguards, not production resource limits.

Reproduce from the repository root using the pinned Node runtime:

```sh
node node_modules/esbuild/bin/esbuild services/node/src/runtime/node-api-process.test-support.ts --bundle --packages=external --platform=node --format=esm --outfile=services/node/.artifacts/node-api-process/fixture.mjs
node services/node/.artifacts/node-api-process/fixture.mjs idle
node services/node/.artifacts/node-api-process/fixture.mjs forced
```

The observed bundle SHA-256 was
`f2bb85eaeed8ec4faddc32e879b3f90cb7c5efdbbc6d069d5b8833cdb6227f7a`.
This bundles source modules with existing packages external; it is not the
shipped Maia executable or a verified dependency closure. The idle/forced modes
do not start Desktop, acquire a profile/database, launch workers, send OS
shutdown signals, or exercise failed/uninterruptible production finalizers.
Those process, artifact, resource, and release gates remain open. Ordinary
Desktop startup now uses only the authenticated loopback HTTP/WebSocket Node API;
the standalone legacy IPC implementation is outside this fixture.

A follow-up `sigterm` mode sends a kernel SIGTERM to its own fixture process
on POSIX after cancelling the SDK caller of one gated ordinary handler. It
installs no signal handler: the official `NodeRuntime` interrupts the main fiber.
An assertion finalizer outside the listener scope verifies interruption without
other failure causes, zero SDK stop callbacks, one force callback, and completed
handler/page-read interruption before emitting the cleanup marker. The observed
peer close carried code 4503 and `server_shutdown`. The process then exited with
code 130, the runner's default interruption code even for SIGTERM.

Unlike normal success, the official runner calls `process.exit` after signal
cleanup. Exit 130 plus the assertion marker therefore witnesses cleanup ordering,
not natural event-loop exhaustion or complete native-resource reclamation. The
fresh signal-capable bundle SHA-256 was
`e67599de66f21f1445e561f6e19a1c1c91673658326b6561d8c28e1bbfe03186`;
its idle and forced modes also retained natural exit zero. Run `sigterm` instead
of `idle` in the command above and expect 130, not zero. The fixture rejects
Windows signal mode. External-supervisor delivery, repeated signals, SIGKILL,
failed finalizers, full Maia process composition, and release parity remain
unqualified. No production behavior or transport policy changed.

A separate source-composition case interrupts six public-SDK caller fibers after
the real executor has dispatched their requests. After six seconds of Effect
test time, status still works but another ordinary request remains saturated;
none of the fixture handlers has completed or been interrupted. Releasing the
handlers records each original request ID once, a fresh ordinary request succeeds,
and subsequent idle shutdown completes without force. This verifies retained
executor ownership, not a remote cancellation acknowledgement, durable
mutation/receipt recovery, safe automatic retry, or an exactly-once protocol.
The ordinary handlers remain fixtures.

HTTP Invocation-header parsing now distinguishes omission from multiplicity.
Raw read-only probes with the real executor reproduced a restriction downgrade:
a canonical singleton attachment returned correlated HTTP 401 for `node.status`,
but identical, different, and mixed-case duplicates returned HTTP 200 because the
parser treated them as absent. Ambiguous headers now fail with uncorrelated
`authentication_failed` HTTP 401 before body parsing. Bearer validation order,
optional omission, canonical decoding, decoded-buffer wiping, and the executor's
existing attachment policy remain unchanged.

Six request forms cover those duplicates plus empty, comma-list, and padded
singleton values. Each makes twenty attempts, alternating full and withheld
bodies while leaving the raw clients half-open past server EOF. All receive
non-echoing 401 responses without advancing the Effect clock; connection capacity
remains reusable. Canonical-singleton executor denial and ordinary public-SDK
status access remain intact, with no stop, force, or ordinary-handler dispatch.
These are synthetic-credential/source-composition checks, not an unprivileged
bearer-authentication bypass demonstration, complete Invocation security, native
resource totals, sustained-flood fairness, process parity, or release acceptance.

The source reconciliation-admission test now observes startup paths through an
Effect `FileSystem` service on a 20-millisecond schedule with a non-renewable
eight-second deadline, rather than depending on filesystem watch notifications.
It also observes the startup fiber: early failures preserve their error and an
early successful exit fails the wait. Deterministic tests cover delayed path
creation without a notification, missing or stalled checks, access failure,
waiter cancellation, and no further probes after completion. The wait does not
interrupt the Node owner. The earlier runtime-directory timeout did not recur in
the isolated diagnostic run, so its exact cause remains unproven; these changes
remove a fixture notification dependency, not a demonstrated production defect.

Pinned Node 24.19.0 `Expect` tests distinguish native responses from Maia
operation handling. Unsupported expectations receive native HTTP 417 with either
a valid or invalid bearer, without operation/journal work or a Maia envelope.
With both body and client FIN withheld, these connections remain open at 4999
milliseconds and close at 5000 under the existing acceptance/header guard.
Native `checkExpectation` handling does not emit the request event that completes
that guard. Although the response advertises `Connection: close`, that header
alone is not cleanup evidence. Twenty sequential attempts per credential case
record only the guard's deadline outcome, no Maia HTTP-write outcome or appended
timeout response; a subsequent authenticated HTTP request succeeds.

For `100-continue`, native HTTP 100 precedes authentication. Wrong bearers then
receive Maia HTTP 401 without correlation or dispatch, including twenty
FIN-withholding attempts. A valid body dispatches once and receives its correlated
HTTP 200; a withheld body expires at the separate five-second body deadline with
HTTP 504 and no correlation. The interim 100 is neither authorization nor an
operation receipt. These are bounded readable-peer tests, not sustained-flood
fairness, blocked native-write, parser/heap, cross-version, or release evidence.
Production behavior is unchanged.

Raw-loopback header-count tests cover the pinned Node 24.19.0 parser. Exactly
64 ordinary headers permit an HTTP operation or WebSocket upgrade; a 65th header
causes native HTTP 431 and connection closure before operation or journal work.
The native rejection carries no Maia envelope, correlation ID, or receipt. Late
`Origin` and duplicate authority headers remain rejected within the 64-header
limit and cannot hide behind count overflow. Each case then completes a fresh
64-header HTTP request. The proposed truncation bypass did not reproduce, so
production settings remain unchanged. This is count-boundary evidence, not a
parser CPU/heap bound, cross-version guarantee, or security/release acceptance.

Four additional framing cases cover equal and conflicting duplicate
`Content-Length`, length combined with chunked `Transfer-Encoding`, and chunked
encoding in a non-final position. Twelve sequential raw connections per case
co-write the malformed request and an otherwise valid authenticated operation.
Every connection receives only the exact native HTTP 400 response without an
envelope or credential echo; neither operation dispatches. A fresh 64-header
request then succeeds. The existing fixture cooperates with peer closure, and
TCP segmentation is not controlled. This is not withheld-FIN cleanup, proxy
parser equivalence, complete request-smuggling protection, native write-pressure,
resource, cross-version, or release evidence. Production behavior is unchanged.

An Effect-owned initial-header guard starts at TCP acceptance, independent of
Node's coarse native header-timeout sweep. Idle, partial, and slowly dripping
headers have a non-renewable five-second deadline. Expiry destroys the socket
without dispatch or a protocol response; no authenticated request identity
exists yet. Parsed HTTP requests and WebSocket upgrades disarm the guard, while
disconnect or owner interruption removes its callback and pending entry. The
ten-connection physical cap bounds the guards. Effect metrics expose pending
headers, finite completion outcomes, and wait duration without header values or
peer identity. Deterministic adapter and raw-loopback tests cover exact expiry,
cleanup, all-ten-slot saturation and reuse, and late headers followed by a
separate body deadline. Raw pre-header clients can still temporarily exhaust
all physical slots, including lifecycle access; this is bounded expiry, not
reserved pre-authentication capacity or fairness against continual reconnects.
Total inbound CPU/memory and built-process qualification remain separate.

Elapsed-duration telemetry for initial headers, unary responses, observation
writes (including control frames), and upgrade rejections now uses Effect's
monotonic nanosecond clock, converted to the existing millisecond metric units.
Wall-clock subtraction previously produced negative or hour-inflated durations
when a test clock correction occurred during pending work. Wall timestamps,
metric names, outcome categories, byte samples, and transport deadlines are
unchanged; the observation warning's `elapsedMs` uses the same monotonic value.

Deterministic regressions shift wall readings forward or backward by one hour
while the official Effect TestClock retains ownership of sleeps and monotonic
time. Completion and interruption still report 4999 milliseconds; deadline
expiry reports 5000. Each boundary records one outcome and one duration, unchanged
after cleanup, another wall correction, and 30 further seconds. These adapter
checks do not measure real OS clock corrections, host-suspend behavior, TCP
pressure, or process/resource acceptance.

HTTP operation bodies now use fatal UTF-8 decoding before JSON/schema parsing,
inside the existing Effect error boundary. The previous replacement decoder
allowed malformed bytes within a valid string field to reach dispatch as changed
text. Raw-loopback tests cover isolated continuation and invalid leading bytes,
missing continuations, overlong sequences, encoded surrogates, out-of-range code
points, and malformed sequences split across HTTP chunks. They receive an
uncorrelated HTTP 400 `frame_invalid` without invoking the executor; a subsequent
valid request still dispatches. Valid multibyte text split into one-byte HTTP
chunks and a literal U+FFFD retain their exact values. Leading BOM rejection is
unchanged, and wrong bearer credentials still receive HTTP 401
`authentication_failed` before body decoding. The fixture records dispatch but
does not execute commands or produce receipts. This is wire-validation evidence,
not a bound on native parser CPU/memory or built-process qualification.

Slow-body qualification covers all ten slots with both Content-Length and
chunked framing. Incoming fragments do not renew the five-second body deadline;
two consecutive full rounds return deadline errors without dispatch and recover
lifecycle admission. Disconnect releases a body slot before its deadline. With
eight subscribed observations and two incomplete HTTP bodies, lifecycle access
is unavailable until a body slot frees; expiry restores access without dropping
the observations. These deterministic-clock loopback cases qualify bounded
recovery, not uninterrupted control reachability or total body-buffer memory.

Control-only qualification fills all ten slots with distinct dispatched shutdown
requests using gated test handlers. Neither six seconds of elapsed time nor a
client disconnect interrupts dispatched work. Disconnect frees the physical
socket, but the handler retains its request permit until completion; further
requests receive `saturated` when no request permits remain. Completion restores
admission and the remaining handlers can finish. The transport intentionally
adds no handler deadline or second authority to force completion. Unresponsive
control handlers can therefore exhaust lifecycle admission until their owner
completes or interrupts them; production-handler, fairness, and built-process
shutdown evidence remain separate.

Unary HTTP response writes now retain request admission until native `finish`,
response close/error, or a five-second write deadline. The old `response.end()`
path returned while a native write could still be pending. Expiry, interruption,
or failed delivery destroys the response; response listeners remain owned until
close and then detach. Finite outcome/duration metrics omit response content and
native error text. Body-size checks and HTTP headers are unchanged, and this
write deadline does not impose a timeout on a dispatched operation.

Unhandled executor defects previously escaped the typed error-envelope branches
and left the HTTP response/socket open after the failed Effect settled. The
request boundary now uses `Effect.onError` to destroy the response on an
unhandled failure, including interruption, while preserving that failure. It
adds no handler deadline and fabricates no response, correlation, or receipt.

Bounded raw-loopback tests inject handler defects, finalizer defects, and
self-interruption. Twenty sequential attempts per case receive EOF with zero
response bytes, without client FIN or advancing the Effect test clock; request
admission is reusable and later healthy HTTP succeeds. One public-SDK attempt
per case returns `outcome_unknown`, with one observed dispatch and no automatic
retry. Journal reads, stop, and force callbacks remain unused. These injected
executor failures establish transport cleanup, not production-resource cleanup,
finalizer-failure propagation to profile ownership, actual process exit, or
safe mutation retry. Application cleanup and receipt reconciliation still own
those decisions.

A native `ServerResponse` fixture over a gated `Duplex` verifies pending work at
4999 milliseconds, completion and exact response bytes after release, cleanup at
5000 milliseconds or interruption, peer close, native write failure, response
errors, synchronous end failure, and an already-closed response. A native
`finish` over a failed generic writable does not count as completion: the writer
also checks the captured socket's public `errored` state. Late callbacks and
errors do not change the first recorded outcome. The fixture controls a
native write callback; it does not establish TCP backpressure or total buffer
bounds. Loopback tests preserve lifecycle/dispatch behavior, including a
shutdown whose requester disconnects before the handler returns. Delivery failure
does not become a second response or cancel that shutdown. Local `finish` is not
peer receipt, and a lost response never establishes non-execution or safe retry.
Full-listener blocked-write pressure, OS/heap bounds, and built-process parity
remain unqualified.

A separate real-loopback unary fixture sends an exactly 1 MiB, schema-valid
`receipt.get` envelope to a client paused before the request. Its receipt and
opaque result are fixture data, not persisted storage or execution evidence.
There are no filler bytes, modified native writes, or increased production
limits. On the observed Darwin arm64 run, local completion occurred within 200
milliseconds while the client had consumed zero response bytes: this did not
establish native write pressure.
The tests allow either pending or completed local writes at that sampling point
because native buffering varies by host; neither state proves peer receipt.

Resuming delivers the exact body, Content-Length, and EOF. Disconnecting without
reading does not cause another dispatch. Independent fixture lifecycle-control
requests work while the peer is paused and after it leaves; metrics remain
one outcome per write after six further seconds of Effect test time. Response
capture is capped at the body ceiling plus 8 KiB of headers. This qualifies
bounded delivery and isolation, not actual lifecycle authority, production
receipt size, socket/heap budgets, or five-second expiry under TCP pressure.
That expiry still requires a transport fixture that demonstrably stalls the
single capped native response; pausing application reads alone is insufficient.

Unary HTTP connections now admit exactly one request, matching their existing
`Connection: close` responses. The native request limit prevents later pipelined
operations from dispatching before the first response can be delivered. A
trailing WebSocket upgrade cannot bypass this limit or write a handshake ahead
of the first response; it pauses inbound reads until the first handler closes
the connection or its shutdown owner forces cleanup. A stalled first handler
retains its original interruption semantics, while a separate connection can
still reach lifecycle control when capacity remains. Pipelined requests are not
a supported delivery path: their rejection responses may never reach the peer.
Clients must not assume non-execution after a lost response; consequential
operations still require the same idempotency key and receipt reconciliation.

Raw-loopback tests cover queued shutdown suppression, ordinary/control bursts,
partial trailing headers/body, `Expect: 100-continue`, valid/invalid upgrade
tails, independent lifecycle access, and the unchanged seven-second shutdown
grace. The earlier source candidate allowed a queued shutdown to execute with
no response bytes delivered while the first request stalled; the regression
now prevents that dispatch.

The listener's Effect-owned `dropRequest` adapter pauses further reads after a
native pipeline rejection. A one-time pause proved insufficient because Node
can resume the socket while draining an incoming message; one socket-owned
resume listener reapplies the pause and removes itself on close. Repeated
rejections do not add listeners or fibers. The first handler and existing
shutdown deadline retain ownership; the adapter neither terminates the socket
nor adds a handler timeout. A counter records native rejections without request
IDs, headers, credentials, or payloads. Phased raw-loopback writes demonstrate
that later test writes no longer trigger additional rejection responses, while
the first response, independent lifecycle access, and seven-second forced
shutdown still work. Native-socket adapter tests cover repeated resumes, guard
cardinality, close cleanup, and isolation between sockets.

Node may still parse already-available bytes and queue synthetic rejection
responses before the pause takes effect. This is not a bound on total native
parser work, rejection buffering, heap/kernel memory, or inbound CPU, and not
proof of rejection delivery or built-process parity. Those qualifications remain
open.

Rejected WebSocket upgrades now have an Effect-owned completion boundary. The
previous `socket.end` path let ten peers receive a rejection and server FIN,
withhold their own FIN, and keep every physical slot beyond six seconds;
independent lifecycle requests then failed with a connection reset. Invalid
upgrade and admission-rejection paths now destroy their socket after local
write completion, peer closure, native failure, interruption, or a five-second
write deadline. Any acquired request permits stay owned until this cleanup;
admitted HTTP operations and observation lifetimes are unchanged. The same
plain-text status, headers, and reason are sent. Local write completion is not
proof that the peer received the rejection.

Raw-loopback tests retain twenty half-open peers for each invalid-route,
observation-saturated, and non-control-saturated case. Rejection bytes remain
unchanged, lifecycle admission works without advancing a deadline or supplying
peer FINs, subscribed observations stay open, and a pending ordinary handler can
finish. Adapter tests cover completion, null-success/error callbacks, already
closed sockets, synchronous throws, peer events, exact deadline, interruption,
late callbacks, and listener cleanup. Effect metrics record finite rejection
outcomes and duration without request headers, peer identity, reasons, or native
error text. These checks do not bound native parser work, prove rejection writes
under a zero TCP receive window, or qualify total memory/CPU and built-process
behavior.

Native `ws` handshake validation has a separate rejection path after Maia's
route and admission checks. Raw-loopback tests reject malformed keys, unsupported
version 12, duplicate subprotocol tokens, and a non-WebSocket Upgrade header.
For each case, twenty readable peers retain their writable side after receiving
the exact native HTTP 400 and server FIN, while seven healthy observations stay
connected. A replacement observation fills the eighth permit, excess upgrades
remain rejected, and an independent HTTP read succeeds. Rejected handshakes
perform no subscription reads or operation dispatch. The tests neither advance
the Effect clock nor send client FINs to recover admission.

This qualifies the pinned native rejection path's cleanup and permit reuse with
readable peers. It does not attribute native `ws` responses to Maia's rejection
writer, prove that writer's deadline or telemetry on this path, or establish
blocked-write, zero-window, parser-resource, process, or release bounds.
Production handshake policy and library settings remain unchanged.

Native rejection errors remain owned until the socket's `close` event, not
merely until its `end` callback settles. A real Node `Duplex` regression showed
that removing listeners in a failed `end` callback left the subsequent native
`error` event without the rejection listener. The boundary now leaves its
listeners attached through destruction and removes them on close. Native write
and finalization failures are covered, including a case with no test error
listener. Delayed native destruction after timeout or interruption can also
emit an error safely; the original outcome and duration remain recorded once,
and close removes the remaining listeners. These stream-adapter tests qualify
Node callback/event ordering, not TCP zero-window behavior or process parity.

A separate raw-TCP fixture exercises rejection behind native write pressure.
It pauses a loopback peer and sends 256 KiB filler chunks, with one callback
outstanding and a 32 MiB cumulative cap. A callback must stay pending for 200
milliseconds with positive `writableLength` and `writableNeedDrain`; otherwise
the fixture fails rather than assuming pressure. The production rejection
boundary then adds exactly its unchanged HTTP response bytes to the native
queue. Neither write completes during another 100 milliseconds of paused reads
or through 4999 milliseconds of Effect test time.

Resuming reads delivers the filler followed by the exact rejection and EOF;
local cleanup finishes even while the peer withholds its FIN. Keeping reads
paused reaches the original five-second rejection deadline, while explicit
interruption finishes earlier. Both destroy the socket, fail the pending filler
callback, clear its native write queue, and remove rejection listeners on close.
Metrics record one original outcome and duration. The filler is test traffic,
not a valid HTTP prefix, and the fixture delegates native writes rather than
running the HTTP listener/admission stack. It qualifies the rejection adapter
under observed native backpressure, not an OS-confirmed zero receive window,
full-listener rejection delivery, total heap/kernel bounds, or process parity.

The awaited-write source candidate waits for the native WebSocket send callback
before reading the next journal page or advancing stream progress. Each write
has a five-second deadline. Failure or interruption terminates the connection:
a queued native write cannot be retracted, so another frame must not follow it
with an uncertain sequence. Local write completion is not a peer receipt.
Clients must recover from their last received signed cursor; an unwritable
connection cannot guarantee delivery of a terminal gap frame. Deterministic
adapter tests and the real-loopback server regressions cover this boundary,
including Node's null success callback.

Every data write checks its UTF-8 size against the 256 KiB frame ceiling and
checks `ws.bufferedAmount + frame bytes + 10` against the 4 MiB budget immediately
before native send. Ten bytes conservatively cover an uncompressed, unmasked
server frame header. Missing, negative, fractional, or non-finite accounting
fails closed. Rejection, timeout, cancellation, or native failure terminates
the socket without advancing the stream. Effect metrics record finite write
outcomes, duration, frame bytes, and valid buffered-byte samples; failure logs
contain only outcome, elapsed time, and byte count, never frame content or
credentials. Each registry owns its metric descriptors. These are native-write
admission measurements, not total heap/kernel-buffer bounds or peer receipts;
terminal-gap delivery still needs separate qualification.

Ping/pong writes share the awaited native writer, five-second write deadline,
and prospective 4 MiB budget, with the RFC 6455 125-byte control-payload ceiling.
The server disables automatic pong writes. One attachment-scoped FIFO owns up
to eight copied ping payloads plus one active pong write, at most 1125 retained
payload bytes outside the native buffer accounting. Pending subscriptions and
blocked snapshot/event reads use the same pump. It never forks per ping;
overflow, invalid payload, write failure, or timeout terminates the attachment.
Disconnect and scope interruption remove listeners, discard queued pongs, and
release admission. Effect metrics report finite admission outcomes, sampled
queue depth, and monotonic queue wait, without recording payloads. Write
metrics now include text, ping, and pong writes.

Heartbeat supervision counts a missed response before awaiting ping completion,
so a pong received during that wait cannot be overwritten. A socket already
closing remains under the existing shutdown/peer-close deadline. Deterministic
adapter tests cover exact byte limits, FIFO copying, overflow, late callbacks,
timeout, and interruption. Loopback tests cover payload echo before subscription
and during blocked reads, heartbeat responses/misses, a native ping burst,
and admission reuse. Inbound CPU limits, total memory, and
durable/peer-acknowledged gap evidence remain unqualified.

The supported `ws` WebSocket constructor hook guards native close-frame
admission before enqueue, including automatic peer replies, protocol failures,
and close frames bundled into HTTP upgrade-head data. It reuses the same
prospective byte budget and counts the optional two-byte close code plus UTF-8
or buffer reason bytes against the 125-byte control-payload ceiling. Invalid
accounting, oversized payloads, and native exceptions terminate without adding
another frame. Native code/UTF-8 validation remains in `ws`; already-closing
and closed sockets keep their native handshake behavior without a duplicate
write or byte charge. Existing application and shutdown close deadlines remain
unchanged. Effect-owned metrics record finite admission outcomes and payload
sizes, never reasons, credentials, or raw errors. Admission is not native-write
completion or peer acknowledgement. Adapter and loopback tests cover exact
boundaries, automatic/upgrade-head replies, protocol/authentication failures,
and permit reuse. Unacknowledged-close loopback tests use a peer subclass that
receives close frames but withholds the native reply through the public close
boundary, without changing library methods. Authentication rejection, reset,
and snapshot/event failures keep admission occupied through 999 milliseconds;
at one second the server force-closes the attachment and the permit is reusable.
Authentication rejection sends no observation data. Established terminal frames
retain their correlation identity. Native protocol errors during blocked reads
interrupt those reads and release admission without waiting for a close reply.
Shutdown instead keeps its seven-second grace: receiving the shutdown close
without replying does not shorten the blocked reader's lifetime, and force
cleanup occurs at 6999 + 1 milliseconds.

A finite reconnect test keeps one subscribed peer open while three successive
generations each fill the other seven observation slots. Malformed JSON,
wrong-bearer subscriptions, and binary subscriptions receive no observation
data or journal reads. With close replies withheld, excess upgrades remain
rejected through 999 milliseconds while the healthy peer receives the next
ordered event/checkpoint in its original stream and an independent HTTP read
completes. At one second all seven rejected peers close; the next generation
reuses their slots. A fourth full generation and a healthy ping/pong exchange
check final admission reuse and attachment liveness. The healthy peer's final
disconnect interrupts its pending read. This is bounded, barrier-driven source
evidence with synthetic journal pages and an injected HTTP handler, not a
sustained reconnect flood, scheduling-latency bound, adversarial fairness proof,
production operation execution, resource accounting, or release qualification.

Those cases use readable loopback peers and do not establish native write
pressure. A separate scoped transport fixture pauses a real loopback peer and
sends binary filler frames until a send callback remains incomplete for 200
milliseconds, with positive native `writableLength`, `writableNeedDrain`, and
`ws.bufferedAmount`. It allows one outstanding filler callback, checks each
send against the byte-admission budget, and fails if pressure is not reached
within 32 MiB of cumulative filler. These injected frames are not product
observations; the fixture uses the production close constructor and observation
handler, not the complete HTTP listener/admission stack.

Under that pressure, authentication rejection admits one close behind the
pending write. The measured native queue grows by the close frame's wire size,
yet the filler callback and close remain incomplete during a further 100
milliseconds with the peer paused. Resuming reads completes the filler callback
and delivers the authentication close after all filler bytes. Keeping reads
paused preserves the connection through 999 milliseconds of Effect test time;
the existing one-second deadline destroys it, fails the pending callback, clears
the native writable queue, and releases the observation pong listener. No
observation text is sent. These tests distinguish admission from observed
completion and forced cleanup under native backpressure. They do not measure
exact OS send-buffer occupancy, total heap/kernel memory, full-listener permit
reuse under pressure, shutdown behind a blocked write, or built-process parity.

Full-listener tests separately pause a subscribed peer and drive protocol-valid
64-record metadata pages through the production observation writer, with no
injected binary frames or native socket hooks. The deterministic database port
gates each page; the test stops when the next page read remains absent for 200
milliseconds and confirms a further 100 milliseconds with exactly one missing
native write completion. Fixture input is capped at 1024 pages and 32 MiB of
cumulative page bytes plus reserved envelope overhead; exceeding either cap
fails the test rather than treating a writable connection as backpressure.
Seven other readable subscribers keep the eight-observation budget full.
Excess upgrades are rejected while an authenticated lifecycle request on a
separate HTTP connection completes through a test handler.

Resuming reads completes the pending write before another page is requested;
the peer separately verifies contiguous event cursors, frame sequence and stream
identity for every released page. Disconnect then permits a replacement
subscription. In the stalled case, no further page is read through 4999
milliseconds of Effect test time. At five seconds the writer records one
`saturated` outcome, a replacement observation receives a fresh snapshot, and
all seven healthy observations stay open. A further excess upgrade is still
rejected, and independent lifecycle requests work before and after recovery.
These cases qualify the production listener's observation admission recovery,
not total resource bounds, durable replay from this synthetic journal, production
lifecycle-handler completion, or built-process parity. The earlier close-pressure
fixture remains separate evidence for close frames queued behind native data
writes.

Full-listener shutdown tests reuse that bounded metadata stream and start drain
after a pending write has aged two seconds. New HTTP connections fail and the
shutdown close is admitted behind the pending data, without completing it. If
the peer resumes at write age 4999 milliseconds, it receives every released
page in order followed by the `server_shutdown` close; the listener finishes
without force. If reads stay paused, the write remains pending through 4999
milliseconds and records `saturated` at its original five-second deadline,
three seconds into drain. The listener can then finish without invoking force;
shutdown neither renews the write deadline nor waits out seven seconds after
all connections have ended.

With an independently stalled dispatched HTTP test handler, the same observation
write timeout does not interrupt that handler or finish listener shutdown. The
handler remains active through 6999 milliseconds from drain start; the existing
seven-second owner invokes force once, closes its request, and interrupts the
handler. These deterministic-clock/native-loopback cases qualify distinct write
and listener deadline ownership, not production control-handler completion,
process exit, durable peer gap receipts, or exact heap/kernel resource bounds.

Observation journal reads select the seven public record fields and retained
extrema in one SQL statement, never private event payloads or command IDs. The
Effect-owned database reader checks the extrema, removes them from the returned
records, validates the existing observation-record schema, and caps each page
at 64 records (or the smaller requested batch). Since the pull loop awaits each
native write, it does not read ahead or accumulate queued pages; durable backlog
stays in SQLite. Real-SQLite tests deny access to private columns, verify a full
page alongside 64 KiB private payloads, and preserve exact bigint cursors,
pagination, and the separate full-event reader. This is a read-side bound, not
proof of total heap/native-buffer usage or terminal gap delivery to a stalled
peer.

Real-SQLite/loopback integration tests consume the public SDK observation
transport using unmodified server-issued cursors. They verify ordered multi-page
replay of stable retained history, wholly filtered pages, reconnects without
omissions or duplicates, exact retained-predecessor admission, and expired-gap
recovery through a fresh snapshot. Private journal-column reads are denied while
observations run. Journal insert statements read native row IDs as bigint before
building command receipts or follow-up results; storage regressions and SDK
replay preserve exact cursors above JavaScript's safe-integer range through
SQLite's signed-integer ceiling. Deterministic pruning between page reads is
covered below; node-wide snapshot completeness, peer-acknowledged gap durability,
and built-process parity remain unqualified.

A separate hot-scan fixture returns synchronous 64-record pages that all fall
outside the requested scope, without a test sleep or per-page gate. Native
ping/pong and an independent HTTP read complete while the scan count advances,
without an observation event frame. Cooperative peer close and abrupt termination
both permit eight replacement observations. Once that full admission reuse
establishes remote cleanup, the hot read count remains unchanged through six
seconds of Effect test time. A client's local termination event alone is not
that boundary: the server may perform another read before observing the close.

The fixture fails above 2048 pages or its live-time deadline; this caps test
input rather than defining a production scan quota. These tests exercise the
existing cooperative scan loop and native I/O responsiveness, not SQLite
throughput, sustained adversarial fairness, a latency/CPU/heap bound, or release
acceptance. Production scheduling and limits are unchanged.

Filtered-page heartbeat tests separately verify the distinction between scanning
and publishing progress. After two wholly excluded SQLite pages, no data frame
arrives through 4999 milliseconds; at the five-second heartbeat the public SDK
receives a signed checkpoint at cursor eight without out-of-scope records.
Reconnecting with that unmodified cursor returns only later matching records in
a new stream. Private journal-column reads stay denied during observations.

Injected page-read saturation before that heartbeat yields a gap retaining the
admitted origin checkpoint, not the privately scanned head. After a received
heartbeat and another filtered page, a gap retains the heartbeat's checkpoint
and next sequence rather than the newer scan position; its oldest/head bounds
still come from real SQLite. The fixture gates reads while appending rows.
These checks qualify source checkpoint selection and SDK receipt in this test,
not a durable acknowledgement protocol, write-pressure delivery, retention-floor
semantics, or release acceptance. Production behavior is unchanged.

Real-SQLite/public SDK regressions also inject an invalid event identifier or a
65-character observation timestamp into the last row of the first or second
page. The reader withholds the entire invalid page, including when that row falls
outside the requested aggregate scope. A terminal `storage_failed` preserves the
existing sanitized message, false retryability, stream identity, and next
sequence without a new checkpoint or raw invalid value. Earlier complete pages
remain valid. After the fixture repairs the row, the unchanged last received
signed cursor replays the withheld matching records without omissions or
duplicates. Private payload and command-column reads stay denied throughout
observations and repair.

These checks exercise existing metadata validation, not a production repair API,
a database-wide integrity guarantee, or release acceptance. In particular, the
observation `recordedAt` schema currently checks length (20–64 characters), not
calendar validity; a non-date of an admitted length does not fail that schema.
No production storage, protocol, retry policy, or transport behavior changed.

An attachment-wide peer guard owns native WebSocket errors and closes during
subscription, initial snapshot reads, event streaming, and terminal recovery.
A disconnect or invalid frame interrupts that attachment's pending reads and
releases its admission without stopping the listener. Loopback regression tests
cover disconnects, oversized frames, and invalid UTF-8 during snapshot/event
reads, plus admission reuse after a peer leaves a saturated listener.

Terminal backpressure recovery uses the actual oldest and head event cursors
from one SQLite statement with independent extrema reads. Zero denotes
an empty retained journal, not an assumed retention floor. Recovery reads have
a one-second Effect deadline; a failed or timed-out read yields the original
terminal error instead of a gap with invented bounds. Gap frames preserve the
last completed write's checkpoint; terminal frames keep stream identity and
the next sequence. Closed sockets skip recovery work. Loopback tests cover gap delivery to a
writable peer, error fallback, stalled-read interruption, and admission reuse.
These checks do not implement retention policy, prove replay completeness, or
provide durable/peer-acknowledged gap receipts.

Resume admission validates authentication and signed cursor identity/scope
before reading retained journal bounds, with a one-second Effect deadline.
A cursor before the oldest retained event's immediate predecessor receives a
terminal `cursor_expired` gap with actual bounds and its signed checkpoint;
resubscribing without that cursor takes a fresh snapshot. A cursor ahead of
the retained head receives `cursor_invalid` reset. Exact predecessor, head,
and empty-journal origin are accepted using bigint comparisons. Invalid bounds
or failed/timed-out reads emit an error without replay. Loopback tests cover
these boundaries, recovery, authentication precedence, and admission reuse
after deadline or disconnect.

Terminal backpressure recovery now shares the resume path's gap validation.
Injected inconsistent bounds previously produced gap frames with an oldest
cursor greater than the head, or a zero/nonzero pair that cannot describe one
retained journal view. Recovery now checks the existing frame schema and those
cross-field invariants before selecting a gap. Invalid evidence falls back to
the original `saturated` error, message, and retryability, retaining the stream's
identity and next sequence without publishing a new checkpoint or invalid bounds.
The protocol schema, storage queries, and recovery/close deadlines are unchanged.

Loopback regressions cover inconsistent extrema, noncanonical or private strings,
negative values, and values above SQLite's signed-integer ceiling. A peer that
withholds its close reply keeps the separate one-second cleanup deadline, then
releases admission. Valid empty/pruned views and exact bigint extrema still
produce gaps carrying the last completed event checkpoint. The empty-view case
allows that older checkpoint to exceed the current retained head after pruning;
it does not invent a durable retention floor. These tests inject invalid database
port results, not observed real-storage corruption or durable gap receipts.

Backpressure gaps also require an established checkpoint. A `saturated` error
during the initial snapshot read or resume-bounds admission previously entered
recovery with the initialization placeholder cursor zero, even when the client
supplied a valid signed nonzero cursor. Those pre-stream failures now emit the
original correlated error at sequence zero without a checkpoint or an extra
recovery read. Error message and retryability remain unchanged. A completed
snapshot or admitted resume still supports a backpressure gap before the first
event, retaining its actual checkpoint and next sequence; authenticated
cursor-expiry gaps during resume admission are unchanged.

Loopback tests cover snapshot and resume initialization failures with both
retryability values, the one-second unacknowledged-close deadline, and admission
reuse. They use a server-issued cursor for position seven, not a rewritten token.
Established-checkpoint cases preserve that cursor rather than replacing it with
zero. This fixes unsupported recovery evidence from injected initialization
failures, not durable peer acknowledgement or release qualification.

Each metadata page now rechecks the requested cursor against retained extrema
from the same SQLite statement as its rows, including an empty-page sentinel.
The page is withheld if pruning has moved the oldest retained row beyond the
cursor's immediate successor or moved the retained head below the cursor. The
reader returns retryable `storage_failed` with resubscription guidance; the
existing stream error path terminates without publishing that page or advancing
its checkpoint. It does not manufacture a `cursor_expired` gap from a second,
potentially newer bounds read. Full-event readers and database transaction
ownership are unchanged.

Real-SQLite/public SDK tests prune after resume admission, between pages, after
a wholly filtered page, and through the entire retained journal after a nonzero
cursor. They observe terminal errors rather than skipped-event pages, preserve
frame identity/sequence, and recover via a fresh snapshot. Pruning only the
already-read prefix continues normally. Storage tests cover empty results,
exact bigint predecessor rejection, private-column denial, and reads inside an
existing transaction. The bounds check is not a durable retention floor:
interior holes cannot be distinguished from numeric allocation gaps, and a fully
pruned journal still looks like an empty origin for cursor zero.

Two real-SQLite/native-loopback SDK tests now characterize those limits using
explicit test-only deletions and unmodified server-issued cursors. Removing
interior event three from five seeded events still publishes records/revisions
one, two, four, and five, followed by a nonterminal heartbeat at cursor five;
no gap is inferred. Removing every event from a three-event journal resets the
prior cursor-three token as `cursor_invalid` without a checkpoint or page read.
A fresh snapshot retains revision three but returns the exact same signed
cursor-zero checkpoint as the original empty snapshot in that signing generation.
The original zero token is admitted, sends no frame at 4999 milliseconds, then
publishes a nonterminal zero heartbeat at 5000. Empty polling can resume before
client-close cleanup without advancing that checkpoint. Private-column reads
remain denied throughout observation.

These are characterization tests, not supported pruning operations or a durable
retention guarantee. The checkpoint does not establish complete history or a
unique projection revision after test-induced row loss. Fixing that would require
a separately scoped durable-floor/allocation contract; these tests add no
production behavior, schema, gap frame, or recovery promise. Crash durability,
multiprocess pruning, and release acceptance remain separate.

File-backed WAL storage tests use independent reader/writer connections with
explicit transaction boundaries. Autocommit reads exclude uncommitted pruning
and reject an overtaken cursor after commit. A caller-held read transaction
keeps both metadata and bounds in its older snapshot until that transaction
ends; the check does not override SQLite snapshot isolation. Already-loaded
metadata stays unchanged after pruning and appending, while the next autocommit
page sees the new retained bounds. Fresh-reader tests preserve the fully-pruned
cursor-zero limitation. The scoped fixture closes both connections and removes
its temporary database on completion or interruption, including with open read
and write transactions. Private-column reads remain denied. These are
deterministic storage interleavings, not multi-process stress, stalled-reader
WAL growth limits, wire-delivery guarantees, or durable/peer-acknowledged gap
evidence.

Snapshot revisions and retained extrema now come from one SQLite statement.
A deterministic WAL regression commits through an independent writer while the
reader prepares its bounds lookup. The former separate queries returned a
revision from before that commit with a cursor from after it; the single
statement returns one consistent view. Requested order, duplicates, missing
identities (revision zero), empty lists, and exact bigint values remain intact.
The read neither starts nor ends a caller transaction. Tests retain an older
caller-held view across the writer commit, refresh after its owner rolls back,
and preserve transaction ownership after denied SQL reads or invalid input.
Private payload and command-column reads remain denied. This fixes snapshot
consistency, not node-wide coverage, durable retention, or multi-process stress.

Additional WAL checkpoint tests retain a four-record autocommit page and a
snapshot across an Effect wait while an independent writer commits 32 events
with 8 KiB private values. Private-column reads stay denied. The loaded values
remain unchanged, and the open reader does not prevent a complete passive
checkpoint or a truncate checkpoint that reduces the WAL file to zero bytes. These tests use a
64 KiB `journal_size_limit` and a one-page auto-checkpoint threshold to exercise
reuse with bounded fixture input, not the production 64 MiB / 1000-page values.

A caller-held read transaction behaves differently under those same writes:
the WAL file exceeds the fixture's reuse target and grows between batches,
while checkpointed frames stop advancing. Passive checkpoint still reports
`busy: 0`; that field alone does not prove complete checkpoint progress.
The reader keeps its original snapshot until its owner ends the transaction.
Commit or rollback permits full checkpoint and truncation before the reader
connection closes; interrupting its Effect scope also releases the pin by
closing the connection. The test fails if the sampled WAL reaches 8 MiB.
This is bounded storage-adapter evidence, not a production WAL growth ceiling,
full-listener backpressure proof, or multi-process stress qualification. Do not
treat the configured reuse target as a proven hard disk-usage limit.

The database release adapter now attempts native close even when its truncate
checkpoint throws. Previously, a checkpoint exception skipped close and left
the handle and any transaction open. Real file-backed SQLite regressions cover
caller-held read/write transactions and an authorizer-denied checkpoint. Release
still fails with `resource_cleanup_failed`; successful native closure does not
turn a failed checkpoint into cleanup success or bypass the existing profile-lock
failure gate. Committed fixture rows survive, uncommitted writes roll back, and
another connection can write after release. An interrupted Effect owner also
finishes the close attempt and preserves the failure outcome.

Normal release still finalizes private file permissions. Permission-finalization
failure remains an error after native closure. An independent reader can instead
make truncate checkpoint return a busy result without throwing; release closes
only its own handle and preserves the other reader's snapshot. That existing
behavior is not proof of complete checkpointing or WAL truncation. These bounded
adapter tests do not prove all native close failures, physical handle counts,
full production lifecycle cleanup, process exit, or a production WAL ceiling.
No retention, migration, protocol, or Desktop transport policy changed.

Source lifecycle cleanup tests now exercise the database failure gate through the
existing `runDesktopNode` composition and public SDK in disposable profiles. A
hardlink added to the test database after readiness causes permission finalization
to fail with `storage_corrupt`. Both SDK shutdown and owner-fiber interruption
remove discovery and the ephemeral credential, close the HTTP listener, and keep
the exact original profile-lock owner record. Removing the test-injected alias
does not release that lock: a same-process contender fails `already_running`
without readiness or a replacement descriptor/credential. Clean finalization
instead removes the lock in both stop modes. SQLite remains readable with the
expected schema and passes `quick_check` in these cases.

The failure appears in the bounded telemetry capture as
`maia.node.database_cleanup_failed`; the shared lock gate also emits its existing
`maia.node.lock_retained_for_unsettled_telemetry` emergency diagnostic for this
database failure. A returned source fiber or accepted shutdown response therefore
does not imply successful resource cleanup. The tests enable no process fixture
and observe unavailable process authority with zero active/tracked trees at
readiness. They do not count physical handles, force a native close failure,
qualify dead-owner recovery or a new process, or prove full production cleanup.
Windows, built-process exit, and Desktop TCP policy acceptance remain separate;
this extends evidence for the existing candidate, not transport enablement.

Separate source-runtime tests replace discovery paths after readiness in
disposable profiles. A privately written, atomically replaced descriptor with a
different instance identity survives release unchanged and logs
`maia.node.connection_descriptor_cleanup_failed` / `resource_cleanup_failed`.
Replacing the credential file with a directory containing a nonsensitive marker
preserves that directory and marker and logs `maia.node.credential_cleanup_failed`
/ `path_invalid`. SDK shutdown and owner-fiber interruption both remove the other
discovery resource and close the listener; a fresh SDK connection fails. SQLite
remains readable, and the captured telemetry and readiness/error output omit the
generated credential. No file-release or authentication policy changed.

Unlike database cleanup failure, these discovery release adapters log and consume
the error without setting the profile-lock retention gate. The lock is removed;
the shutdown owner fiber succeeds, while the interrupted owner retains its
interruption exit. Neither result proves every discovery path was removed.
Follow-up tests restart the source runtime in each disposable profile. The
existing startup path replaces the safe stale descriptor and reaches readiness.
The credential directory instead produces `path_invalid` without readiness,
a new descriptor, IPC endpoints, or a retained lock; its marker remains unchanged.
The fixture explicitly removes that directory before restarting successfully;
no automatic repair or recovery API is added.

Each restarted Node publishes a new instance identity and credential. A public
SDK client sending the previous token to the new listener cannot request
shutdown (`remote_error` / `authentication_failed`); current SDK status still
reports the new ready instance, and current-credential shutdown succeeds.
Final cleanup removes both discovery files and the profile lock, closes the
listener, and leaves SQLite readable. Both generated tokens are absent from the
captured telemetry and successful generation's readiness/error output.

The restart cases also carry an unmodified, public-SDK observation checkpoint
from before shutdown. With the new credential and the same exact aggregate
scope, the old cursor receives one correlated terminal `reset` at sequence zero,
with the new instance's current context, reason `cursor_invalid`, no checkpoint,
and the cursor-reset close code/reason. Each source start creates a new signing
key; the old signature is rejected before its instance claim is trusted, so this
is not an `epoch_changed` diagnosis. A fresh subscription without that cursor
returns the same missing-aggregate revision-zero snapshot at event cursor zero,
with the current instance and a distinct signed cursor and stream identity.
The SDK fixture waits for each peer close before proceeding.

Separate nonempty-journal cases use scoped sibling SQLite connections to seed
two synthetic metadata events through the existing transactional journal helper.
They do not execute a product Session command. The public SDK first observes
aggregate revision one at event cursor one. After either SDK shutdown or
owner-fiber interruption, the same-profile source restart retains that snapshot
metadata while rejecting the unchanged prior signed cursor as `cursor_invalid`.
A fresh current-instance checkpoint at cursor one then replays the second seeded
event at cursor two and sequence one, without replaying event one. The event
frame omits the seeded private payload and command metadata. A final snapshot
reports revision/cursor two; clean shutdown removes discovery and lock paths,
closes the listener, and leaves SQLite readable.

This qualifies bounded committed journal persistence across orderly same-process
source restart, key-generation fencing, and replay after a fresh checkpoint.
It does not establish product mutation authorization or receipt recovery,
retention-gap recovery, dead-owner/crash durability, multiprocess writer stress,
path-race resistance, credential secure erasure, physical-handle accounting,
Windows behavior, built-process exit, or full cleanup qualification. Production
behavior and Desktop transport policy remain unchanged.

Observation upgrades and active subscriptions share an eight-permit ceiling
within the existing ten-connection limit. Excess upgrades fail before the
WebSocket handshake, preserving two slots for HTTP operations. Pending
subscriptions consume the same observation budget as authenticated ones;
failed handshakes, authentication failures, and disconnects release their
permits. Observations also share a nine-permit non-control budget with parsed
ordinary HTTP operations, leaving one lifecycle-control slot. Authentication and
strict parsing precede the protocol-owned control/ordinary classification;
excess ordinary work receives a retryable, request-correlated HTTP 429 without
dispatch. Unary HTTP responses close their connections so idle keep-alive sockets
cannot retain physical admission. Tests cover authenticated shutdown under
ordinary-only and mixed observation/HTTP saturation, repeated rejection and
permit reuse. Partial bodies, slow headers, control-only saturation, and
pipelined response head-of-line blocking are not solved by this dispatch reserve.

Owner-approved retirement removes the Unix-socket/Windows-pipe service from
ordinary Desktop startup. The Node now starts only its authenticated loopback
HTTP/WebSocket listener; credentials, exact Host authority checks, profile
ownership, discovery, lifecycle-control admission, cleanup, and receipts remain
unchanged. The unused legacy listener, channel, and length-prefixed framing
modules have been removed. Compatibility profile endpoint fields remain only
for bounded discovery and cleanup behavior; ordinary startup does not create
IPC endpoints. Outstanding evidence includes total outbound
accounting and durable gap evidence, pre-dispatch connection saturation, replay
completeness under retention changes, and broader built-process parity. Coverage semantics also need
contract clarification: the current snapshot enumerates only
explicitly requested aggregate identities, not every aggregate when a node-wide
scope is used. Changing that label alone would not prove a complete node-wide
snapshot.

The authenticated local protocol implements the release-disabled
`workspace.membership.attach`, `workspace.select`, and
`workspace.context.show` client candidates. SQLite owns bounded cross-project
membership, one durable active Workspace context, exact project/repository
ownership, independent context and Workspace revision fences, canonical prompt
input projections, events, and replayable receipts. Attach commits membership,
target revisions, event, and receipt in one transaction. Select also fences the
prior active Workspace/context pair before atomically committing the target
focus, target revisions, active pointer, event, and receipt; cached clients
cannot overwrite this authority.

The Node also implements the release-disabled voice orchestrator. It derives a
fresh ephemeral scope, versioned prompt, and exact `maia` tool from that active
Workspace authority; accepts only bounded `ask` and `status` calls; rejects
stale scopes; and caches idempotent results by scope/tool-call ID under fixed
retention limits. `status` returns only a bounded safe Node projection. `ask`
creates the same durable relay preview used by the ordinary API, gives the
proof-bearing result only to the trusted client, and gives the model a
proof-free confirmation-required result. It cannot approve or dispatch the
relay, expose a generic operation, or grant ambient runtime authority.

A static Node binding table now compile-time checks that every method in the
protocol voice feature registry belongs to the exact typed voice executor. The
ordinary Effect router still performs explicit dispatch and dependency checks;
the registry cannot invoke code, supply a missing service, or bypass policy.
The bounded quality gate also compares that declaration with the SDK, CLI
classification, voice policy, and reviewed Desktop allowlist.

The Node separately implements the release-disabled `voice.pi.relay.preview`,
`voice.pi.relay`, and `voice.pi.relay.reconcile` authority. Preview resolves the
sole eligible public Maia Pi Session and snapshots its private runtime Session
and activation command generation with exact Workspace/context revisions. Schema
v28 persists only a digest of the short-lived one-time proof. At most 1,024
unconsumed previews are admitted globally; pressure evicts only the oldest
expired preview with no relay or receipt, while exact reissue does not consume a
new slot. Relay binds the local actor, method, body intent digest, command,
Workspace/context revisions,
public Session, and expiry, then consumes the proof atomically with preparation;
an exact relay replay bypasses a second consume. Dispatch revalidates authority,
proof expiry, and global capacity in the same immediate transaction that claims
the relay phase. Reconcile exposes only
`previewed`, `expired`, `prepared`, `dispatching`, `acknowledged`, or
`outcome-unknown` plus public authority fields. Delivery acknowledgement,
duplicate receipts, and uncertain outcomes remain durable, while raw body,
proof material, and private runtime identities stay out of public results.
Production composition intentionally omits the external Pi adapter and therefore
fails closed until that boundary is explicitly reviewed and wired.

The internal `previewManagedVoiceTurn` storage adapter stages an exact running
Pi Session turn for trusted confirmation, without sending it. It requires an
explicit Session revision and a Node-supplied voice authority (actor, voice scope
identity, expiry, Workspace and context revisions). It validates the current
Project focus and ready activation, normalizes the utterance, and binds those
inputs plus the authoritative prompt context into the existing preview store.
The existing 30-second proof TTL is capped by voice expiry. The reserved
`managed_voice_` command namespace cannot enter external relay preview or apply.
The internal orchestrator `prepareManagedTurn` resolves authority from its existing
four-entry, Node-issued in-memory context map and fixed local-user actor. It checks
the exact scope and prompt digest plus current Workspace identity and revisions
before calling the database adapter; storage rechecks authority transactionally.
Contexts remain usable under the existing Workspace, prompt and four-context
eviction checks; a first managed ask after 31 seconds succeeds on the same context.
Each new managed call instead binds a 30-second confirmation deadline from its
first preparation, using the Effect clock. Its original tool call ID and exact
input fingerprint share the existing bounded call cache with legacy calls.
Duplicate preparation returns the original proof and deadline without another
storage write, including after expiry. Confirmation reconstructs the original
expiry authority and rejects expired previews; callers recover receipts through
`receipt.get`. A reserved entry survives uncertain preview failure without minting
new authority on retry. Context eviction drops its call records.
`src/voice/orchestrator.test.ts` checks these per-preview guarantees with the
deterministic Effect clock. Missing, evicted, or mismatched contexts fail closed.
This is bounded local context authority, not a persisted voice session or proof
of live audio.
The command identity and proof are Node-generated; callers cannot supply actor,
voice expiry, or Workspace authority. No public operation, SDK method,
orchestrator action, or Desktop behavior is added.
The stored `pi` / `pi-rpc` identity is the current managed runtime identity, not
independent proof of a live worker. `turnSendSupported` is explicitly false.
Internal confirmation now consumes the exact confirmation atomically,
revalidates authority, and wakes the existing turn scheduler with an idempotent receipt;
this adapter does not approve, queue execution, or dispatch a turn.

## Provider pools

The node implements the public `provider.pool.list` read from owner-only `auth.json` in the Maia home (`MAIA_HOME`, default `~/.maia`), the file `maia login` writes. It rejects symbolic links, hard-linked or non-`0600` files, projects bounded OAuth providers as pools (API keys stay in the same file but are not leased), applies the default model from the home's `config.toml` when present, and returns credential-free summaries with active, unexpired private leases subtracted.

A node-private SQLite authority selects an exact structurally safe credential deterministically and records only bounded lease metadata. Acquisition is transactional, exclusive, fixed-TTL, and operation-idempotent; private hydration and release require the exact revision and fence, and release is idempotent. A global private operation ledger binds acquire/release replay to internally computed canonical request digests. Startup and pre-selection reconcile expiry, while private hydration resolves only the exact current safe credential. Managed Pi binds one lease to one exact session, supplies its credential through bounded initialization into the worker's in-memory auth store, imposes a lease-bounded process lifetime, and releases after positive process-cleanup proof. Cleanup failure or uncertainty preserves the lease until expiry reconciliation. There is no public protocol, SDK, or CLI lease operation and no renewal.

## Agent boundary

The active `pi` boundary is an out-of-process official-Pi managed worker with a curated environment and explicit private Maia-owned state. Before persistence, each activation records the one default provider pool, provider, and model; recovery reuses that exact selection. Launches require the private manager path, `pi-managed-session` ownership, hard containment, and a self-contained worker bundle whose packaged closure and interpreter identity are verified. Public Session creation takes either a Pi agent definition or a vendor executor (`claude-code` or `codex-cli`) bound to one account Connection; the Node picks the Connection by usage when the caller names only the executor kind. Storage schema v29 preserves existing Codex and Pi rows, events, and receipts while requiring immutable `pi` / `pi-rpc` identity for new Sessions and activations. Compatibility projection strips those private fields; current start and turn mutations reject preserved legacy rows, historical turn reads remain available, and startup terminalizes non-Pi activation rows without dispatch. The packaged Windows Job Object host supplies the production hard-containment path; hosts without qualified native process authority fail closed.

Dormant Codex and Pi RPC Session runtimes and the unused installed-harness version detector have been removed. Separately registered Codex/Pi RPC probes, integration-authorization operations, and filesystem-only installed inventory remain; they do not create, activate, or mutate Sessions and are not advertised by CLI help. Historical migrations and compatibility readers preserve legacy durable data. See [`ROADMAP.md`](../../ROADMAP.md).

## Executable size budget

On 2026-09-07, two fresh Node package builds of the current tree with pinned
Node 24.19.0 each produced a 1,765,649-byte `maia-node.mjs` with SHA-256
`1dfb888fd2dfed39706fea27c2d5c4e1bf09e75536fd112a142cfac98460a950`. The
hard ceiling is therefore `ceil(1,765,649 / 65,536) * 65,536 + 65,536 =
1,835,008` bytes, leaving one additional 64 KiB step after rounding (69,359
bytes, 3.93%). This replaces the 1.25 MiB ceiling that a current-toolchain
foundation rebuild had already exceeded; that reconstruction is not evidence
of historical CI output. The 200 ms authenticated-readiness budget and every
other timing threshold remain unchanged.

## Bootstrap confirmation reader

The bootstrap confirmation reader consumes exactly one strict UTF-8 JSON frame
through EOF from an approved, ownership-transferred inherited Node `Readable`.
On Darwin, a child `stdio: "pipe"` endpoint is a Unix-domain socket, not a
FIFO; Node does not probe FD 3, accept files/FIFOs, open a listener, or create a
network protocol at this boundary. EOF, the 4 KiB maximum, deadline, preview
binding, and scope closure are enforced before a confirmation is accepted.

`bootstrap-confirmation-reader.fd3.integration.test.ts` bundles the current reader
with the existing esbuild dependency and launches an intentional Node 24 child.
Its test-only fixture constructs `net.Socket({ fd: 3, readable: true, writable:
false })`; no production import opens FD 3. Real fourth-stdio-pipe tests cover a
valid EOF frame, absent/file channels, wrong/truncated/extra/oversized/empty
frames, and SIGTERM interruption with the writer open. Output is bounded to
secret-free outcome markers; parent timeout kills and awaits child closure.
The suite targets Linux/Darwin and explicitly skips unsupported platforms,
including Windows. This is reader evidence, not launcher ownership, controlling
TTY confirmation, public operation/receipt wiring, or bootstrap authorization;
those compositions remain unimplemented. Managed Session FD 3 is unchanged.

## Development

```sh
pnpm --filter @maiaos/node build
pnpm --filter @maiaos/node lint
pnpm --filter @maiaos/node typecheck
pnpm --filter @maiaos/node test
```

Tests use deterministic clocks, identifiers, transports, and resource layers where practical. Production behavior is claimed only when observed at its real boundary.
