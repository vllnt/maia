# Team Workspace first-owner bootstrap

> **Status:** Task 42 canary design plus a module-local protocol schema
> prototype. Nothing here is registered, callable, persisted, or release
> qualified. It adds no listener, credential, key, dependency, remote identity
> provider, or runtime extension. The existing execution `Workspace` remains
> unchanged.

This document defines only the smallest prerequisite for a team Workspace: one
empty local Control Node can create its first User, local Device, CLI client
registration, team Workspace, and owner membership after an explicit local
confirmation. Invitations, additional members or Devices, grants, remote
pairing, multiple Nodes, active-context selection, and execution-Workspace
renaming are deferred.

## Decision: authority comes from the OS profile owner

The current local Node API bearer is transport authentication, not first-owner
authority. Possessing it must never be sufficient to choose or create the first
owner.

The canary reuses the narrower authority already enforced by local discovery:
the current OS account owns the exact profile runtime directory and its private
credential and descriptor; reads are bounded, no-follow, metadata-stable, and
followed by an authenticated `node.status` identity probe. The Node binds the
resulting local principal server-side. Requests cannot submit an OS identity,
User ID, Device ID, role, Node ID, profile path, credential, or authority claim.

This is an OS-account trust boundary. An interactive terminal prompt provides
an explicit operator ceremony, but it is not cryptographic proof of physical
user presence. Stronger user-presence, Keychain, biometric, managed-device, and
remote identity claims remain out of scope.

## One-shot confirmation channel

A bearer-only HTTP request cannot complete bootstrap. The canary requires a
new, bootstrap-only inherited channel owned by the local launcher:

1. `maia node bootstrap --profile <name>` starts an otherwise ordinary empty
   local Node with a private child-process pipe inherited as file descriptor 3.
   The launcher composition must transfer exclusive ownership of its readable
   endpoint to the confirmation reader; that composition remains unimplemented.
   The reader uses Effect's Node readable adapter, not uncancellable raw file
   reads or a named FIFO. No path, descriptor number, or pipe bytes enter a
   protocol request or result.
2. Preview uses the ordinary loopback request transport. The CLI prints the
   exact reserved identities, names, Node epoch, digest, and expiry.
3. The CLI opens its controlling terminal directly, refuses redirected or
   unavailable input, and requires `YES <preview-id>`. It then writes one
   bounded confirmation record containing the preview ID, input digest, command
   ID, and Node epoch to the inherited pipe.
4. Apply still uses the ordinary loopback transport, but the Node commits only
   when the unexpired in-memory preview, apply request, and unread inherited
   confirmation record match exactly.

The pipe accepts one strict JSON record of at most 4 KiB of UTF-8 bytes,
terminated by EOF, with a five-minute read deadline and no additional frames.
EOF without a record, extra bytes, invalid UTF-8, an invalid inherited channel,
launcher exit, timeout, Node restart, or any ownership-state change must close
that channel and dispose the pending preview. The scoped reader destroys its
owned readable and awaits closure; it clears its frame buffers. This does not
claim zeroization of immutable decoded strings or Node's internal buffers.
Successful apply must permanently disable bootstrap for that profile state;
preview/apply handlers are not implemented yet.

The confirmation record is an internal channel frame, not a third operation or
a general IPC protocol. It conveys explicit approval separately from the
bearer, but does not upgrade the ceremony into cryptographic user-presence
proof.

## State and invariants

The Node owns one bootstrap aggregate with revision `0` (`unowned`) or `1`
(`owned`). There is no transition back to `unowned` and no import, reset,
replace-owner, force, or `all` target.

Apply is one SQLite transaction that creates exactly:

- one `ControlNodeIdentity` with the Node-reserved ID and current epoch;
- one active `User`;
- one active local `Device` owned by that User, with authentication kind
  `local-os-profile-owner` and no generated key material;
- one active CLI `ClientRegistration` for that Device;
- one active team `Workspace` (`kind: team-workspace`);
- one active `WorkspaceUserMembership` with role `owner`;
- one active `WorkspaceDeviceMembership` that cannot outlive or elevate the
  User membership;
- one active `ClientActiveContext` for that User/client/Workspace;
- one ordered bootstrap event and one durable receipt.

Every new aggregate revision and policy revision starts at `1`. The Node, User,
Device, client, Workspace, memberships, active context, event, and receipt are
committed together or not at all. No legacy execution `Workspace`,
`workspace_memberships`, or `active_workspace_context` row is read, rewritten,
or treated as team authority.

After commit, the existing profile bearer remains only the process-scoped local
transport credential. The Node resolves it to the fixed bootstrap-created
User/Device/client; the request cannot select another principal. Apply issues
no credential or key. A later managed-credential slice must replace this local
mapping before remote or additional-device access exists.

## Exact internal protocol: two operations

These are module-local canary contracts. They must not enter the public request
registry until protocol, SDK, Node handler, CLI, receipt, event, authorization,
and contract parity land in one complete release-disabled vertical slice.

### 1. `team-workspace.bootstrap.preview`

Exact parameters:

```json
{
  "schemaVersion": 1,
  "commandId": "command_01",
  "expectedBootstrapRevision": "0",
  "ownerDisplayName": "Ada",
  "workspaceName": "Ada's Workspace"
}
```

`commandId` uses the existing 1–128 character protocol identifier grammar.
Names are NFC, contain no NUL/control character, have no leading or trailing
whitespace, and encode to 1–160 UTF-8 bytes. Input that is not already
normalized is rejected rather than rewritten.

The request accepts no IDs other than `commandId`, no role, no authority field,
no credential or proof, no path or profile, and no client timestamp. The Node
resolves the exact profile, OS-owner evidence, Node epoch, and current bootstrap
revision, reserves all new IDs, and returns:

```json
{
  "schemaVersion": 1,
  "method": "team-workspace.bootstrap.preview",
  "releaseQualified": false,
  "authoritySource": "local-os-profile-owner",
  "commandId": "command_01",
  "expectedBootstrapRevision": "0",
  "nodeEpoch": "epoch_01",
  "nodeId": "node_01",
  "userId": "user_01",
  "deviceId": "device_01",
  "clientId": "client_01",
  "teamWorkspaceId": "team_workspace_01",
  "role": "owner",
  "inputDigest": "sha256:<64 lowercase hex characters>",
  "previewId": "preview_01",
  "issuedAt": "<RFC 3339 timestamp>",
  "expiresAt": "<RFC 3339 timestamp>"
}
```

The digest is SHA-256 over canonical UTF-8 JSON containing the apply method,
schema version, command ID, expected revision, the two exact normalized names,
Node ID, Node epoch, and every reserved ID, with lexicographically sorted keys
and no insignificant whitespace. Preview performs no durable mutation. One
profile may hold at most one pending preview. Its TTL is two minutes and never
survives restart. Preview issues no opaque proof token; these binding values
are not authority. The matching inherited confirmation remains Node-private
evidence of the explicitly approved local ceremony.

### 2. `team-workspace.bootstrap.apply`

Apply repeats the exact preview intent and adds only the binding values:

```json
{
  "schemaVersion": 1,
  "commandId": "command_01",
  "expectedBootstrapRevision": "0",
  "ownerDisplayName": "Ada",
  "workspaceName": "Ada's Workspace",
  "previewId": "preview_01",
  "inputDigest": "sha256:<64 lowercase hex characters>"
}
```

Before storage, the Node rechecks the current OS owner and private profile
metadata, exact Node identity and epoch, unowned revision `0`, preview expiry,
normalized input digest, every reserved ID, and the matching unread FD 3
confirmation. The transaction result is bounded to the created IDs, fixed
`owner` role, bootstrap revision `1`, delivery (`new` or exact `duplicate`),
and the existing receipt shape. It returns no proof, credential, key, path, OS
identifier, or raw authority evidence.

The receipt method is `team-workspace.bootstrap.apply`, its target is the exact
new Node with type `control-node-bootstrap`, its actor is the new User, and its
aggregate revision is `1`. Same command ID plus same digest returns the prior
receipt/result without another write. Same command ID with another digest
fails with `idempotency_conflict`.

No third bootstrap read is needed. The apply result is the initial state
projection. After an unknown transport outcome, the CLI uses existing
`receipt.get(commandId)` on the same profile; its stored result contains that
same bounded projection. If no receipt exists and the Node remains unowned with
the same live preview and unread inherited confirmation, apply may be retried with
the same command and binding values. The internal consume prototype invalidates
its store after every admitted attempt; it does not implement durable retry. An owned Node
without the matching receipt is `bootstrap_integrity_failed`, never permission
to bootstrap again.

## Fail-closed errors

The first implementation must use a closed error set and mutate nothing on all
failures:

| Code                              | Condition                                                                     |
| --------------------------------- | ----------------------------------------------------------------------------- |
| `bootstrap_already_completed`     | any owner/bootstrap revision already exists                                   |
| `bootstrap_authority_unavailable` | unsafe/changed OS ownership or profile metadata                               |
| `bootstrap_confirmation_required` | no exact unread inherited confirmation                                        |
| `bootstrap_channel_invalid`       | Inherited channel is absent, invalid, oversized, malformed, or has extra data |
| `bootstrap_preview_expired`       | preview or confirmation deadline elapsed                                      |
| `bootstrap_binding_mismatch`      | digest, command, preview, IDs, Node identity, or epoch differ                 |
| `revision_conflict`               | expected revision is not current revision `0`                                 |
| `idempotency_conflict`            | command ID already binds another normalized digest                            |
| `bootstrap_integrity_failed`      | partial/inconsistent ownership evidence is observed                           |

`bootstrap_already_completed` has priority over bearer possession or a
new confirmation: there is no implicit takeover. A matching concurrent apply
commits once and returns one `new` plus one `duplicate`; a conflicting apply
fails. Random mismatches do not consume a matching confirmation, but attempts
are bounded by the single preview and its fixed deadline. Success, expiry,
channel failure, ownership change, or restart consumes/disposes all pending
material.

## Prioritized negative evidence

The minimum implementation gate is:

1. **P0 — no takeover:** existing owner, revision `1`, partial ownership rows,
   or legacy Workspace data never permits a second bootstrap or repair path.
2. **P0 — bearer is insufficient:** valid local bearer plus exact preview binding values but no
   matching inherited confirmation produces no read or write transaction.
3. **P0 — exact binding:** wrong command, digest, preview ID, epoch, reserved ID,
   normalized name, expiry, or profile metadata produces no mutation.
4. **P0 — atomicity and recovery:** injected failure at every row/event/receipt
   write leaves revision `0`; commit with a lost response is recovered only by
   the same-profile receipt.
5. **P1 — concurrency:** same intent is one commit/one duplicate; different
   intent is one commit/one deterministic conflict.
6. **P1 — disposal:** EOF, timeout, extra frame, launcher exit, restart, and
   success each close the channel and dispose the pending confirmation evidence.
7. **P1 — strict schema:** caller-supplied IDs, role, authority, credential, proof,
   path, UID, profile, timestamp, or unknown fields are rejected.

The module-local protocol prototype should retain exactly three bootstrap test
groups: valid preview/apply shapes; rejection of caller authority and malformed
bindings; and apply-result/receipt/owner relationship checks. Real authority,
transaction, concurrency, and disposal evidence belongs to the later Node and
CLI boundary tests, not schema tests.

## Next implementable vertical slice

One canary-only change should implement just this contract in repository order:

1. finish the two module-local Effect schemas and their three strict contract
   test groups;
2. register both release-disabled internal methods with risk, confirmation,
   receipt, error, and CLI-only exposure metadata;
3. add SDK bindings without exposing Node-private inherited confirmation
   evidence or channel internals;
4. add one scoped Node bootstrap service, two handlers, the FD 3 adapter, and
   one atomic SQLite transaction;
5. add only `maia node bootstrap`, its controlling-terminal confirmation, exact
   JSON output, receipt recovery, and built local canary tests.

Do not add invitations, member administration, grants, remote transport,
Keychain, Desktop/mobile projection, dynamic registry loading, or another
operation in this slice. Until all five steps and their parity checks land
together, the schemas remain an uncallable prototype and no bootstrap or team
Workspace capability may be claimed.
