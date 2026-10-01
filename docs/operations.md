# Maia operations, observability, and qualification

## Purpose

This document closes the deployment, persistence, security, observability,
recovery, and release contracts shared by Maia Node and Maia Swarm. Domain data
and operations remain owned by the Protocol registry and the relevant
architecture document.

The operational goal is not literal capture of every byte. It is **no
unobservable authoritative transition**: every accepted command, state
transition, activation, attempt, effect, message, Routine tick, placement,
provider attempt, confirmation, and recovery decision has a durable event or
receipt and a live redacted projection. Secrets, hidden reasoning, raw audio,
and policy-forbidden content are intentionally invisible.

## AI dependency outage and manual recovery

**R10 target recovery contract.** All Maia/Workspace/Project coordinator scopes
share the [same readiness policy](./maia-swarm/architecture.md#roles-and-readiness):
LLM + Jev for automated decisions, LLM-only execution workers with central setup.
Missing/disabled/unhealthy required dependencies are explicit unavailability, not
permission for a different LLM, cached-score bypass or autonomous FIFO mode.

1. Record the affected capability and exact pending requests/branches. Stop new
   affected AI decisions/dispatches; retain bounded blocked state and expiry.
   Do not confuse a provider timeout with proof of failed/cancelled work.
2. Continue authoritative observations, receipts, finite lease handling, actual
   acknowledgements, cancellation and unknown-effect reconciliation. Already-admitted
   work may progress within its frozen grants; a boundary requiring new unavailable
   AI preparation waits. Losing Jev must not kill an unrelated running worker.
3. Keep authenticated manual CLI/API/SDK reads and supported explicit controls
   usable without evaluator credentials. Render deterministic status/confirmation
   views and explain AI unavailability. Manually configured LLM work still requires
   its own available LLM, grants and budgets; it is not a hidden coordinator fallback.
4. Restore the configured dependency, inspect health and reconcile original
   invocation/operation receipts before resumption under the admitted policy.
   Revalidate owner, revisions, consent, expiry, context and budget. Do not replay
   uncertain provider spend or consequential effects under new identities.
5. Rebuild queues/context projections from authorized journal checkpoints where
   needed. Discard stale semantic selections; retain required outcomes and delivery
   identities. Resume bounded deferred feedback only after scope/channel checks,
   not as a burst of duplicated messages or speech to every connected device.

Qualify provider-down, malformed/late output, restart and recovery with deterministic
Effect Layers/clocks before approved live trials. Test manual controls with zero
evaluator calls; separately test worker/provider behavior and missing reasoning
models. This runbook neither introduces CLI commands nor claims installed capability.

## Supported v1 topology

V1 uses one authoritative Control Node and zero or more disposable Execution
Nodes:

```text
CLI / TUI / SDK / mobile / voice / A2A
                   |
          authenticated operations
                   |
        Control Node + Swarm services
        SQLite + JSONL + artifacts
                   |
        fenced assignments and events
          /        |         \
 local worker  Execution Node  external executor
```

The Control Node is the only writer of durable Project, Session, activation,
queue, reservation, assignment, event, effect, receipt, and trace-outbox state.
Swarm runs initially in that process as Effect services. Execution Nodes run
workers, hold expiring assignments, and return fenced events; they do not own a
copy of control-plane truth.

This deliberately avoids leader election, leaderless SQLite replication,
distributed transactions, and another hosted database. Control Node high
availability is not a v1 claim. Recovery uses verified backup plus worker
reconciliation. Extraction to a separate Swarm service or datastore requires an
ADR, a second real consumer or measured write bottleneck, and an online
migration preserving operation/event/receipt semantics.

The requested portfolio deployment uses an always-on **master VPS Control Node**
with optional VPS-local workers, a full Desktop SDK client, an independently
enrolled execution supervisor on the user's computer, and additional Execution
servers. This is one domain, not cross-Control federation. The local source
candidate is unchanged by that target: qualify the exact VPS Linux distribution/
architecture, managed secret store, process/service ownership, containment,
private transport, backup/update/recovery and laptop host profile before launch.
The current macOS-first secret-store evidence does not qualify a Linux VPS.
Desktop exit, laptop sleep and VPS outage must produce distinct observed states;
no hidden local controller substitutes for an unreachable master. See
[DF-21](./clients/portfolio-dogfood.md#df-21--full-desktop-with-master-vps-and-laptop-execution).

Supported deployment profiles are:

| Profile          | Transport                               | Workers                | Release scope |
| ---------------- | --------------------------------------- | ---------------------- | ------------- |
| local foreground | authenticated loopback HTTP/WebSocket   | local only             | source slice  |
| local service    | loopback API; managed credential target | local only             | v1            |
| tailnet control  | mTLS over tailnet                       | local and remote Nodes | v1 candidate  |
| public internet  | none                                    | none                   | non-goal      |

Tailscale Funnel and unauthenticated TCP are never enabled by default.

## Process and filesystem contract

On macOS the first qualified service manager is `launchd`. Linux `systemd`
support requires the same contract and its own clean-host evidence. A Linux
Node runs as a systemd user unit with `Delegate=yes` and
`DelegateSubgroup=node` (with lingering enabled for the user), so its process
host can create one cgroup v2 directory per worker tree next to the Node's own
cgroup. It needs Linux 6.12 or later for Landlock signal scoping; on an older
kernel every worker launch fails with `landlock_unavailable`. Hard containment
bounds the worker tree's resources and cleanup; it does not isolate a hostile
worker from the files and services of the user it runs as (see
[external executors](./maia-swarm/external-executors.md)). Windows is
unsupported in v1 and fails with `platform_unsupported` rather than silently
dropping containment controls.

Current source paths are profile-specific, not the flat target layout below.
The [profile locator](../packages/protocol/src/local-node/profile-location.ts) derives the profile
directory from the first 16 hexadecimal characters of SHA-256 over the effective
user identity and profile name, separated by `:`. Runtime roots are:

- macOS: the system temporary directory plus `maia-<user identity>`.
- Linux: an absolute, bounded `$XDG_RUNTIME_DIR` plus `maia`, otherwise the
  temporary-directory fallback above.
- Windows: `%LOCALAPPDATA%/Maia/runtime`.

Each runtime profile directory contains `connection.json`, `auth.token`, and
`instance.lock`. [ProfilePaths](../services/node/src/runtime/profile-paths.ts)
separately places `maia.sqlite` in a profile subdirectory of the state root:
`~/Library/Application Support/Maia/state` on macOS, `$XDG_STATE_HOME/maia/state`
(or `~/.local/state/maia/state`) on Linux, and `%LOCALAPPDATA%/Maia/state` on
Windows. Observability uses the corresponding sibling `observability` root and
profile subdirectory with `events.ndjson`. An explicit `runtimeRootOverride`
co-locates these files in the overridden runtime profile directory; it does not
migrate existing state. These are source-resolution facts, not platform or
release qualification. The [`~/.maia` provider-pool default](../services/node/src/provider/pool-store.ts)
is a separate configuration boundary, not the default database root.

The [profile-resource tests](../services/node/src/runtime/profile-isolation.integration.test.ts)
compose two profiles under one temporary override root using real locks,
ephemeral credentials, and SQLite. Synthetic journal commits reuse command and
aggregate IDs with different profile data; revisions and events remain separate.
Duplicate owners are rejected. Closing and reacquiring either profile preserves
the survivor's credential, lock ownership, and ability to commit; the reopened
profile retains its earlier receipt and rotates its credential. These are
same-process, orderly resource-scope tests, not application startup, transport
authentication, cross-user security, crash recovery, native Windows, or release
qualification. No listener or worker is started.

The [application-startup fixture](../services/node/src/application/profile-isolation.integration.test.ts)
starts two explicit profiles through `runDesktopNode` under one temporary root.
It checks separate discovery descriptors, credentials, locks, SQLite files,
and finalized observability records. After one authenticated SDK shutdown, the
survivor retains its descriptor, credential, lock, database identity, and read
operations. Both orderly shutdowns remove transient resources while preserving
valid SQLite and profile-specific telemetry. This is same-process, same-user
source startup with ephemeral loopback listeners and no workers, not bundled
CLI, native Windows, hostile cross-user, crash, or release qualification.

The [configuration-isolation tests](../services/node/src/configuration/isolation.test.ts)
resolve concurrent explicit temporary user roots with the same profile name and
preserve independent values, source paths, digests, and provenance. Operation
overrides and explicit profile selection remain per resolution, repeated
resolution restores the baseline, and a present canonical root wins over an
alias. Escaping includes fail without changing the other root; on non-Windows
platforms, the same holds for a Project include symlink into another user root.
This is current-source resolver evidence over synthetic temporary roots, not
full precedence or security qualification, real-home-root coverage, native,
CLI, or hosted qualification, or Windows symlink evidence. It changes neither
default root nor profile selection.

Runtime-profile isolation and configuration resolution are not yet joined at
application startup: `runDesktopNode` accepts `profile` and
`runtimeRootOverride`, but has no configuration-root input and does not compose
`NodeConfiguration`. The tests above therefore do not establish startup-bound
effective configuration isolation. That requires an explicit startup binding
and its own integration evidence; a runtime profile must not be described as a
resolved configuration profile.

The v1 Control Node target layout is:

```text
~/.maia/config.jsonc                 # user desired configuration
~/.maia/projects.jsonc               # user desired Project locators
~/Library/Application Support/Maia/  # macOS durable runtime root
  node.sqlite
  control.lock
  endpoint.json
  evidence/
  artifacts/
  backups/
  spool/
~/Library/Logs/Maia/                 # best-effort process diagnostics only
```

The runtime root and files are owned by the service OS user, mode `0700` for
directories and `0600` for regular files. Node opens security-sensitive files
descriptor-first, refuses symlinks and ownership/mode mismatch, and verifies
identity after reads. Project repositories are untrusted inputs and never
inherit runtime-directory authority.

Node acquires an exclusive `control.lock` before opening the database for
write. A second writer fails with `node_already_running`. `endpoint.json` is an
owner-only, atomically replaced descriptor containing protocol version, Node ID,
socket/TCP locator, public certificate fingerprint, process start time, and
readiness state; it contains no bearer credential.

Shutdown order is: stop admission, mark draining, expire/transfer assignments,
interrupt bounded local workers, flush required event/receipt transactions,
checkpoint JSONL outbox, close streams, close SQLite, remove endpoint descriptor,
release lock. Forced shutdown is detected and reconciled at the next start.

## SQLite contract

V1 SQLite runs on a local APFS or ext4-class filesystem. Network filesystems,
cloud-synchronized folders, removable media, and multiple writer processes are
unsupported.

Required connection settings are:

```sql
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;
PRAGMA trusted_schema = OFF;
```

One Effect service owns the writer connection and serializes write
transactions. Bounded read connections use snapshot transactions. Every
mutation atomically writes aggregate rows, revision, ordered events, receipt,
effect state, and trace-outbox rows. External effects use a committed intent
before invocation and a second transaction for the observed outcome. Database
busy beyond five seconds returns `storage_busy`; the command is not reissued
without receipt reconciliation.

Node runs `quick_check` at normal startup and `integrity_check` before backup,
after unclean shutdown when the WAL is suspect, and during `maia node doctor
--deep`. WAL checkpointing occurs after 64 MiB, before backup, and during clean
shutdown. Admission pauses at 90% configured disk budget; consequential writes
fail closed at 95%. Read-only status and export remain available while safe.

Every table has an explicit schema version, foreign keys, unique idempotency
constraints, aggregate revision check, created/updated timestamps, retention
class, and indexes matching registered queries. Cascading deletion is forbidden
for durable domain history. Archive/tombstone is the default.

## Evidence JSONL and artifacts

SQLite is the authority for current domain state, events, receipts, and the
trace outbox. JSONL is immutable evidence optimized for export and evaluation;
it is not a second command database.

The projector claims contiguous outbox ranges by owner, writes canonical UTF-8
records to a temporary segment, fsyncs the file, renames it atomically, fsyncs
the directory, then marks the range projected in SQLite. Each segment manifest
contains first/last owner sequence, record count, byte count, previous segment
digest, content digest, encryption key ID, created time, and classification.

Startup handles:

- temp file without manifest: quarantine and replay from outbox;
- manifest without database marker: verify then adopt idempotently;
- database marker without file: health becomes `evidence_degraded`, admission
  of consequential operations pauses, and backup is forbidden;
- digest or chain mismatch: quarantine, hold affected Project, and require an
  explicit repair/rebuild operation with receipt.

Artifacts use the contract in [`reference/contracts.md`](./reference/contracts.md).
Inline event content is bounded to 64 KiB. Larger content becomes an encrypted
artifact reference after classification and redaction.

Runtime evidence never lives beside `.maia/agents` or `.maia/routines`. An
explicit export may write under ignored `.maia/state/exports/`, but Node never
reads that directory as configuration, evaluation authority, or recovery state.

## Backup, restore, and disaster recovery

`maia node backup preview` freezes the current schema/registry/key manifest and
returns estimated size and blocking conditions. `maia node backup create`
requires confirmation and produces an encrypted directory containing:

- a SQLite online-backup image after a passive WAL checkpoint;
- the required JSONL segment set through the committed outbox watermark;
- artifact manifests and referenced encrypted blobs;
- schema, protocol, registry, Node, Project, and encryption-key identifiers;
- file sizes and SHA-256 digests;
- a signed backup receipt.

Credential material and Keychain master keys are not copied. The manifest lists
required key IDs so an operator can verify recoverability before accepting the
backup. Default local-service policy creates one daily backup, retains seven
daily and four weekly backups, and refuses to delete the last verified backup.

`maia node restore verify <path>` is read-only. Restore requires a stopped Node,
empty target runtime directory, exact confirmation, compatible binary, all
required keys, and successful full integrity/digest checks. It restores into a
new directory, starts in reconciliation-only mode, fences all prior assignments,
reconciles external effects, then atomically switches the endpoint after an
operator applies the restore plan. It never overwrites the source runtime root.

Release objectives are:

| Failure                    | RPO            | RTO        |
| -------------------------- | -------------- | ---------- |
| worker/process crash       | zero committed | 5 minutes  |
| Control Node process crash | zero committed | 10 minutes |
| Control Node disk loss     | 24 hours       | 60 minutes |
| one Execution Node loss    | zero committed | 10 minutes |

Qualification injects process kill, power-loss equivalent, disk full, locked
database, truncated segment, missing artifact, missing key, interrupted backup,
and interrupted restore at every documented phase.

## Execution-only process target

Status: planned; implemented source profile paths above remain unchanged. Remote
capacity is a reduced composition of the existing Maia Node executable, not a
new daemon product or independent Control Node. MN0 freezes explicit exclusive
startup mode and CLI help before implementation. Execution-only mode must reject
Control database/business-handler startup; its OS service manager supervises
only its own exact process group, never a matching name or arbitrary PID.

Use an owner-private enrollment root under the qualified platform's Maia state
root, partitioned by exact Control Node and Execution Node identity:

```text
execution/<control-node-id>/<execution-node-id>/
  supervisor.lock       # one supervisor for this exact enrollment
  enrollment.json       # public IDs, certificate metadata, secret-store reference
  assignments/          # bounded reconciliation checkpoints, never control truth
  spool/                # bounded unacknowledged evidence with source sequence
  artifacts/            # authorized, size/digest-checked transfer staging
  environments/         # only explicitly prepared/admitted execution directories
```

The same owner/mode, no-follow, descriptor identity, and lock rules as Control
state apply. Private keys and repository/provider credentials belong in the
qualified OS secret store, not these JSON files, argv, environment, or logs.
Environment grants may instead reference an existing validated directory;
neither layout grants worker access to other runtime state nor allows imports
to escape approved roots. Runtime sockets/temporary handles use the platform's
private runtime directory, not a shared repository directory.

The process connects outbound to the pinned Control Node through the existing
HTTP operation and WebSocket observation contracts over qualified tailnet mTLS.
It exposes no inbound worker-control API. MN0 defines a machine-authenticated
assignment projection and exact reads/acknowledgements/renewals/evidence operations
on that transport. Notifications are not launch authority; reconnect reconciles
assignment, lease, worker incarnation, and outstanding effects before starting.
Issue #5 transport groundwork is reused, not a new SSH or RPC implementation.

MN0 also fixes spool count/byte/age limits, acknowledgement/truncation rules,
lease TTL/skew budget and monotonic local disconnect deadlines. Registration
heartbeats use the existing five-second/four-miss placement policy. Safety
requires a bounded local stop on lease loss; a Control-side fence does not prove
an unreachable process has stopped. Exhausted required-evidence storage stops
new admission and triggers bounded safe interruption or explicit uncertainty,
not silent authoritative record loss. Process-tree cleanup, abrupt reboot,
spool corruption/loss, and Control restore must pass host-specific tests before
qualification. Local checkpoints cannot renew a lease or authorize a relaunch.

## Identity, enrollment, and secrets

The current local source candidate uses a random bearer from an owner-private
profile runtime directory over an exact `127.0.0.1` HTTP/WebSocket listener.
The descriptor and credential are bounded and read without following symbolic
links; Node authenticates before reading request bodies and rejects browser
ambient-authority requests. This is source-candidate transport authentication,
not the final managed-device credential lifecycle.

The v1 target binds local callers to one Maia device record. The first local
bootstrap creates the Control Node identity and an admin device after explicit
OS-user confirmation. Credentials are random 256-bit secrets stored in macOS
Keychain and represented publicly only by ID, fingerprint, scopes, issue time,
expiry, and revocation state.

Tailnet enrollment uses a one-time, five-minute pairing challenge displayed by
an already authenticated admin client. The joining Node generates its key pair;
the Control Node issues a scoped client certificate bound to Node ID, device ID,
tailnet identity evidence, allowed Projects/capabilities, audience, and expiry.
mTLS authenticates transport. Maia authorization still checks the current grant
and revocation revision on every request. Certificate rotation begins at 50% of
TTL. Revocation immediately fences assignments and streams.

Enrollment is authorized by the verified local owner through the managed admin
operation/confirmation boundary; the current profile bearer alone is not enough.
A remote Execution Node gets a machine principal and machine device record, not
User Device membership or user/operator authority. Its certificate audience is
one exact Control Node. Its grants allow only machine operations for its own
assignments, prepared environments and evidence. MN0 must define this separate
principal branch in protocol authentication; do not fabricate a client Session
or reuse a user login to make the current client context accept a machine.
Team invitations and multi-Control-Node UI are not required for the single-owner
pool, but owner bootstrap, managed admin authorization, revocation and explicit
Project/capability grants are required. Repository preparation credentials need
the same qualified secret handling even when no model/provider is involved.

Provider credentials are stored under one `SecretStore` Effect service. The
first qualified backend is macOS Keychain. There is no plaintext or environment
fallback in managed mode. A worker receives a short-lived, single-Connection,
single-activation credential through its inherited private channel; it never
receives the Keychain locator or a reusable refresh token unless the provider
adapter strictly requires it. Credentials are absent from argv, environment,
stdout, receipts, events, crash diagnostics, and core dumps.

Connections have one owner actor, optional Project grants, allowed capability
set, revision, and lifecycle. Sharing, default changes, revoke, transfer, and
logout are mutations with preview, CAS, receipt, and audit event. Revocation
prevents new activations immediately; active inference is interrupted after a
10-second grace, while external uncertain effects enter reconciliation.

## Capability enablement and kill switches

Risk-bearing ingress and execution are controlled by one protocol-owned
capability registry. Initial defaults are `disabled` for remote Node enrollment,
A2A ingress, MCP, web egress, voice tool proposals, external executors,
unsandboxed process execution, and telemetry export. Local IPC, bounded
workspace reads, and redacted local evidence are the only baseline capabilities.

An enablement record contains exact capability ID, owner actor, Project and
Connection scopes, adapter/schema/policy digests, revision, expiry, reason, and
required evidence. A Project may narrow a user or Node enablement but cannot
broaden it. Enable, extend, disable, and revoke follow preview, confirmation,
CAS, idempotency, receipt, and audit-event rules. Expiry fails closed.

Kill switches are typed revocations, not process-global environment flags:

1. `capability.revoke` rejects new matching operations immediately;
2. Node fences matching queued and running assignments at the next safe edge;
3. in-flight external effects are interrupted when supported or enter
   `outcome-unknown` reconciliation;
4. streams receive a terminal policy-revision event;
5. recovery cannot resume until a newer explicit enablement is admitted.

The Control Node exposes a local-admin emergency hold for one exact Project,
Connection, peer, Node, or capability. There is no `all` mutation target. A
machine-wide incident is represented by separately previewed exact targets in
one bounded target set and one receipt.

## Live observability contract

### Scoped graph and coordinator disclosure

The [Node graph snapshot contract](./maia-node/architecture.md#authoritative-graph-snapshots-and-semantic-views)
extends this observation owner, not a new graph store. Materialize only observed
relationships; carry source revisions, per-owner watermarks and explicit partial/
paginated coverage rather than claiming one global atomic snapshot. Semantic
classifier overlays are inferred and separately attributed, never authoritative
state or scheduling edges.

Human/operator and system-service observation scopes do not flow into model
Sessions. Enforce the [coordinator discovery ceilings](./maia-swarm/architecture.md#coordinator-ownership-and-visibility)
before filtering/traversal, counts, sampling, export and cache lookup. A Project
cannot discover sibling existence through node/edge IDs, logs, correlation links,
errors, counts or cursors; a Workspace cannot discover other Workspaces. Parent
mediation keeps full protected audit lineage but projects only admitted content
and recipient-safe references. Existing evidence-retention requirements remain;
non-disclosure does not mean destroying provenance. Recheck revocation on replay,
page fetch, evaluation dispatch/result reads and context loading.

Qualification includes PF-22/DF-22 and PF-24/DF-24 in addition to the ordinary
observation tests. Separate prompts/processes are not proof of hard containment;
code-capable coordinator/worker profiles must pass their exact OS isolation gates.

### Coverage invariant

The following records are mandatory and unsampled:

- command accepted/rejected and authorization decision;
- aggregate state transition and revision;
- activation admission, queue, assignment, start, heartbeat, terminal state;
- worker spawn/exit/fence and attempt identity;
- effect intent, invocation, result, timeout, unknown outcome, reconciliation;
- message accepted/claimed/processed/dead-letter;
- Routine tick planned/queued/started/terminal;
- budget reservation, settlement, release, overrun, and provider usage;
- placement, lease, drain, handoff, and stale-writer rejection;
- provider/Connection selection, fallback attempt, rate limit, and circuit state;
- preview, confirmation issue/consume/invalidate;
- voice session/turn/tool lifecycle without raw audio;
- A2A ingress/update/cancel/artifact/replay decision;
- backup, restore, migration, retention, purge, and integrity action.

Every record carries Project, Session, activation, attempt, effect, command,
receipt, actor, Node, Connection, provider, and correlation IDs when applicable.
Absence is represented by a typed null/not-applicable field, not an omitted
correlation silently guessed by clients.

### Node-wide streaming plane

The Control Node is the only application-facing streaming server. Every Agent
Session becomes observable when it is created; no worker, Agent definition, or
Project needs to enable a logger or know that a client is attached. Agent,
Swarm, Node, provider, voice, A2A, security, storage, and scheduler records enter
one normalized observation plane.

```text
workers / Node services / provider adapters / Swarm
                  |
          bounded batch emitters
                  |
        ObservationIngress + redaction
          /                         \
 authoritative lane          diagnostic lane
 SQLite event/outbox          bounded spool/coalescing
          \                         /
          logical observation partitions
                       |
       projections + processor checkpoints
                       |
             StreamBroker fan-out
          /        |        |        \
       CLI/TUI   mobile   desktop   Swarm processors
```

The two lanes prevent a debugging subscriber from affecting execution:

| Lane            | Content                                                                | Delivery rule                                                                                                     |
| --------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `authoritative` | commands, revisions, receipts, effects, terminal messages, final usage | committed atomically or before semantic completion; never sampled; failure pauses admission at the next safe edge |
| `diagnostic`    | text deltas, progress, debug logs, span details, metric snapshots      | non-blocking bounded batches; coalesce first, then drop with a mandatory gap summary                              |

Final assistant/user messages, tool/effect outcomes, provider attempt state,
usage settlement, and lifecycle transitions are authoritative. Token-by-token
or byte-by-byte deltas are not. The diagnostic lane may merge adjacent deltas
into larger chunks; the final canonical message or artifact still commits on
the authoritative lane. Therefore overload can reduce live granularity but
cannot hide the final turn or authoritative state.

The diagnostic lane does not insert one SQLite row per log or token delta. Node
appends normalized batches to checksummed spool segments and records segment
range/manifests plus partition watermarks. Authoritative observations reuse
their existing SQLite event/outbox rows. This keeps high-volume diagnostics off
the control-store hot path while preserving bounded replay and explicit gaps.

No subscriber, projector, evaluator, exporter, or Swarm processor can apply
backpressure to a worker. Required lifecycle writes already belong to the
operation/effect commit path; streaming fan-out happens only after commit.
Diagnostic emission uses one bounded queue per process and never awaits a
client. Saturation emits an authoritative `observation.gap` record containing
source, time/sequence range, coalesced and dropped counts, byte count, and
reason. Coverage is then explicitly `degraded`, never silently complete.

### Partitioning, fan-out, and bulk processing

Observation records retain the gap-free `ownerSequence` for causal truth and
also receive a logical `(partitionId, partitionSequence)` after normalization.
V1 uses 32 logical partitions selected by a versioned stable hash of
`nodeId + projectId-or-ownerId`. Cross-partition order is never inferred. A
cursor contains the topology revision, authorized filter digest, policy
revision, expiry, and the acknowledged sequence vector for only the partitions
matched by that query.

One aggregate subscription can cover many Projects, Sessions, and domains. The
broker evaluates an authorized compiled filter once per batch and fans out a
shared immutable batch; it does not create a producer subscription per Session
or per worker. Slow consumers have independent bounded queues and are
disconnected with their last acknowledged resumable cursor. They cannot retain
ingress buffers or block another subscriber.

Initial v1 limits are deterministic and benchmarked:

- one normalized record: 64 KiB; larger content becomes an artifact;
- worker diagnostic queue: 2,048 records or 8 MiB, whichever occurs first;
- local ingest batch: up to 128 records or 512 KiB, flushed within 50 ms;
- subscriber queue: 1,024 records or 4 MiB;
- 64 live subscriptions per actor and 1,024 per Control Node;
- stream heartbeat: 5 seconds; three missed heartbeats close the stream;
- one client query: at most 64 Project IDs, 256 Session IDs, 16 domains, and
  64 event types; larger portfolio views use server-owned saved filters.

Policy may lower these limits. Raising hard limits requires benchmark evidence
and a configuration admission. At 75% diagnostic-queue utilization, adjacent
text/log records coalesce. At 100%, diagnostics drop and the gap record is
mandatory. Authoritative-store pressure uses the disk and outbox admission
gates above; it never degrades into unrecorded execution.

Bulk processing is modular but not another workflow engine. Each registered
`ObservationProcessor` declares input schema versions, authorized filter,
partition ownership, batch limits, deterministic output schemas, checkpoint
version, and retry/dead-letter policy. Node stores one checkpoint per
processor/partition and delivers at least once. Processors must be idempotent
for `(processorId, partitionId, partitionSequence)` and write projections plus
checkpoint atomically. Rebuild starts from an exact snapshot/watermark.

Processors may build Session timelines, Swarm scheduling projections, usage
rollups, health, evaluation datasets, search indexes, or retention manifests.
They cannot mutate an Agent Session or Project directly. A processor that needs
an action submits a normal registered operation with actor/service identity,
causation, idempotency, authorization, and receipt.

V1 implements `ObservationIngress`, `ObservationPartitioner`,
`ObservationStore`, `ProjectionRunner`, and `StreamBroker` as separate Effect
services inside the Control Node. Their interfaces permit moving projection or
fan-out workers out of process when measured load requires it. V1 does not add
Kafka, Redis, NATS, or another database. Extraction must preserve cursor,
checkpoint, authorization, redaction, gap, and replay fixtures exactly.

Extensibility has three explicit levels:

1. a new producer adds a Protocol-owned domain/event schema and emits through
   `ObservationIngress`;
2. a first-party materialized view adds an admitted
   `ObservationProcessorDescriptorV1` and deterministic processor Layer;
3. an application or analytics service consumes the public SDK feed with its
   own scoped grant and resumable cursor.

Project code cannot load an in-process Node processor. A future external durable
sink uses an out-of-process `ObservationSinkAdapter`, exact capability grant,
digest-pinned descriptor, isolated checkpoint, egress classification, and
revocation. It may export to a bulk analytics store without making that store a
Maia authority or runtime dependency. This boundary allows later columnar,
search, or queue backends without changing workers, observations, Swarm, or
application APIs.

### Live read model

Node maintains bounded read projections for:

- global health and storage/evidence lag;
- Projects, Sessions, activations, attempts, workers, and attachments;
- queue entries, reservations, fairness, Routine ticks, and messages;
- effects and outcome-unknown reconciliation;
- Connections, provider attempts, rate limits, usage, and spend;
- Nodes, leases, assignments, and handoffs;
- voice and A2A lifecycle;
- trace integrity, retention, backup, and restore status.

Clients use snapshot-then-events subscriptions. A snapshot includes its exact
watermark; subsequent events begin at the next sequence. Cursor gaps produce a
typed reset and a new snapshot. Each client has bounded buffers; a slow client
is disconnected with a resumable cursor rather than blocking Node.

The canonical CLI surface is:

```text
maia observe health [--watch]
maia observe feed [--domain <domain>] [--project <id>] [--session <id>] [--importance <authoritative|diagnostic>] [--follow]
maia observe sessions [--project <id>] [--state <state>] [--watch]
maia observe session <session-id> [--after <cursor>] [--follow]
maia observe activations [--session <id>] [--state <state>] [--watch]
maia observe effects [--project <id>] [--state <state>] [--watch]
maia observe routines [--project <id>] [--watch]
maia observe queue [--project <id>] [--watch]
maia observe nodes [--watch]
maia observe providers [--connection <id>] [--watch]
maia observe voice [--session <id>] [--watch]
maia observe a2a [--project <id>] [--watch]
maia observe pipeline [--processor <id>] [--watch]
maia observe trace verify [--project <id>] [--deep]
```

`maia monitor` remains a deprecated alias during migration. Mobile, desktop,
and TUI clients call the same SDK queries and streams; they have no separate
telemetry backend.

Local IPC and tailnet-authenticated WSS carry the same framed subscription
protocol. HTTP snapshot plus SSE may be offered as a compatibility projection;
it cannot expose a different event schema or cursor. Subscription authorization
is checked at open, snapshot, replay, and each policy revision. A revoked grant
terminates the exact stream with a policy event and cannot be resumed with the
old cursor.

### Session timeline

`observe.session` returns one normalized timeline. It contains user/peer/Routine
messages, assistant text deltas, tool calls/results, state changes, interactions,
budget usage, attempts, worker lifecycle, effects, and receipts in causal order.
Hidden reasoning is represented only as bounded metadata such as duration and
token usage. Tool/provider content is redacted and artifact-backed when large.

This timeline is the debugging contract for the basic TUI and future mobile
interface. A developer can prove which turn is running, which input produced it,
which worker/attempt owns it, which tools ran, why it stopped, and whether all
required evidence reached durable storage.

### Health state

Health is a deterministic state machine:

| State        | Meaning                                                              |
| ------------ | -------------------------------------------------------------------- |
| `healthy`    | mutations, workers, evidence, storage, and required adapters operate |
| `degraded`   | reads work; a bounded subsystem is lagging or unavailable            |
| `blocked`    | consequential admission is paused to preserve authority or evidence  |
| `recovering` | startup, restore, migration, or reconciliation is in progress        |

Each failing check returns a stable diagnostic code, severity, affected scope,
first/last observed time, evidence IDs, operator impact, and exact remediation.
No composite `healthy: true` may hide a failing required check.

## Metrics and SLOs

Metric labels are limited to component, operation family, outcome, state,
provider adapter, and deployment profile. Project/Session/user IDs are never
metric labels; they remain trace fields.

Required metrics include:

```text
maia_operation_duration_ms
maia_operation_total
maia_event_commit_duration_ms
maia_trace_outbox_lag_records
maia_trace_projection_failures_total
maia_session_state_total
maia_activation_queue_wait_ms
maia_activation_duration_ms
maia_worker_heartbeat_age_ms
maia_effect_outcome_unknown_total
maia_message_delivery_age_ms
maia_routine_tick_lag_ms
maia_budget_reserved_micros
maia_budget_settled_micros
maia_provider_attempt_total
maia_provider_rate_limited_total
maia_assignment_lease_age_ms
maia_observer_dropped_records_total
maia_observation_ingress_batch_records
maia_observation_ingress_queue_used_ratio
maia_observation_coalesced_records_total
maia_observation_gap_records_total
maia_observation_processor_lag_records
maia_observation_broker_subscriptions
maia_observation_broker_disconnect_total
maia_storage_used_ratio
```

Initial deterministic-control-plane release gates, excluding live provider
latency, are:

- read operation p95 below 100 ms and p99 below 250 ms;
- mutation commit p95 below 200 ms and p99 below 500 ms;
- local activation admission p95 below 500 ms;
- event visible to a live observer p95 below 500 ms;
- authoritative observation fan-out adds no synchronous worker wait beyond the
  existing durable operation commit;
- diagnostic emission p99 below 2 ms before local queue acceptance;
- trace-outbox lag below 5 seconds in steady state;
- required Swarm processor lag below 1 second in steady state and below 10
  seconds at the qualified burst load;
- stale worker fenced within 20 seconds;
- zero duplicate consequential effects in all fault tests;
- zero missing required events/receipts in the acceptance corpus.

Benchmarks record machine profile, repository revision, registry digest, dataset,
warm-up, workload distribution, sample count, percentile method, result JSON,
and allowed 10% regression budget. Live providers are reported separately.

## Retention, export, and privacy

Default v1 retention is:

| Data                             | Default                        |
| -------------------------------- | ------------------------------ |
| command receipts/events          | 90 days                        |
| redacted Session traces          | 30 days                        |
| operational debug logs           | 7 days                         |
| evaluations                      | 90 days                        |
| generated artifacts              | 30 days                        |
| redacted opt-in voice transcript | 7 days                         |
| raw audio                        | never persisted                |
| exported bundles                 | 7 days or explicit shorter TTL |

Project policy may shorten retention. Lengthening requires user-level policy
and preview. Purge scans references, previews exact classes/counts/bytes,
commits tombstones and receipt, deletes encryption keys or blobs, and verifies
absence. Legal hold is an explicit user-level grant and is visible in every
purge preview.

Exports are encrypted, actor- and destination-bound, classified, expiring
artifacts. Access, download, revoke, and purge are audited. Maia cannot prove
deletion of an independently copied external file and states that limitation in
the receipt.

## Doctor, alerts, and incident response

Diagnostic codes are registry-owned. Minimum categories are configuration,
identity, authorization, storage, evidence, worker, scheduler, provider,
placement, security, retention, and compatibility. Each code defines severity,
blocking behavior, deterministic check, remediation, and whether auto-remedy is
allowed.

The Maintenance Agent may create a proposal containing exact source digest,
evidence IDs, patch, risk, conflicts, validation command, expiry, and required
approver. It cannot apply its own proposal. `autoApplySafeChanges` is limited to
registry-classified reversible changes that do not alter authority, provider,
network, retention, tool grants, or code.

Required operator runbooks are exercised in release tests:

1. regain local admin access and revoke a device/Node/Connection/peer;
2. recover worker orphan or outcome-unknown effect;
3. respond to disk pressure, SQLite corruption, or JSONL chain failure;
4. rotate a compromised provider or Node credential;
5. hold/drain a Project or Node and complete a handoff;
6. backup, restore, migrate, and roll back safely;
7. isolate hostile A2A/MCP/artifact ingress;
8. preserve evidence and produce a redacted incident export.

The repository must ship `SECURITY.md` before remote or third-party ingress is
qualified. It defines supported versions, reporting contact, disclosure
process, secret-rotation expectations, and out-of-scope claims.

## Test and release evidence

Every slice has unit, schema/contract, repository integration, SDK/CLI, fault,
security, and end-to-end tests at the lowest useful boundary. Deterministic
Layers provide clock, IDs, filesystem, SQLite, worker process, provider,
secret-store, transport, and scheduler behavior.

Mandatory fault points include:

- before/after aggregate commit, event insert, receipt insert, outbox claim,
  segment write/fsync/rename, and projection marker;
- worker spawn, initialize, heartbeat, tool call, interrupt, terminal frame, and
  process exit;
- provider timeout, 429, token expiry, partial stream, callback loss, duplicate
  event, and outcome unknown;
- diagnostic queue saturation, coalescing, explicit gap, spool truncation,
  processor crash before/after projection commit, duplicate batch, checkpoint
  rewind, partition lease loss, slow subscriber, cursor reset, policy revoke,
  and broker restart with hundreds of aggregate subscribers;
- Routine DST/catch-up, queue reservation rollback, lease expiry, Node loss,
  split-brain attempt, and handoff;
- OAuth replay/account mismatch, stolen/revoked device, cross-Project access,
  symlink/path race, inherited secret/FD, SSRF/DNS rebinding, artifact traversal,
  prompt/tool injection, and voice confirmation replay;
- backup/restore/key loss and every migration phase.

A release evidence bundle contains repository revision, packed artifact hashes,
SBOM/notices, registry digest, schema/migration versions, clean-host transcript,
all test summaries, fault matrix, benchmark JSON, backup/restore proof,
credential scan, and owner sign-off. Exceptions require a named authority,
expiry, affected gate, mitigation, and public diagnostic; silent waivers are
forbidden.

The benchmark bundle additionally records authoritative/diagnostic mix,
coalescible ratio, partitions, batch sizes, producers, subscribers, processor
count, records/bytes per second, ingress/commit/fan-out latency, CPU/RSS, spool
growth, drops/gaps, checkpoint lag, reconnect recovery, and worker/provider
latency with observation disabled versus enabled. Qualification fails if
subscriber count changes worker emission count or slow consumers measurably
increase worker/provider latency beyond the recorded regression budget.
