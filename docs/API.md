# Maia API reference target

Status: proposed `v1alpha1` contract. No endpoint is implemented yet.

The API has three lanes:

1. canonical operations for every query and command;
2. read-only projections optimized for clients;
3. resumable events and voice/A2A transport endpoints.

Business mutations exist only as canonical operations. Resource projections do not expose ad-hoc `PATCH` or `DELETE` routes.

## Conventions

- Base URL: `https://<maia-node>/v1`.
- JSON fields: `camelCase`.
- Time: RFC 3339 UTC.
- IDs: opaque, stable, prefixed UUIDv7/ULID-style values such as `fac_`, `tsk_`, `run_`, `ses_`, `wkr_`, `prv_`, `rcp_`.
- Pagination: `?limit=100&cursor=<opaque>`.
- Ordering: stable server order documented per resource; never client timestamps.
- Missing truth: explicit `unknown`/`stale` status, not a fabricated zero or healthy state.
- Compatibility: additive changes within v1; breaking changes require a new major base path.

## Authentication and command headers

| Header | Requirement |
| --- | --- |
| `Authorization: Bearer <token>` | Required except liveness and public/basic Agent Card. |
| `X-Maia-Device-Id` | Required for paired-device sessions. |
| `X-Maia-Request-Id` | Optional caller correlation ID; server returns one if absent. |
| `Idempotency-Key` | Required for commands and confirmation. Reuse on retry. |
| `If-Match: "<revision>"` | Required when an operation declares compare-and-set. |
| `X-Maia-Protocol-Version` | Optional client compatibility declaration. |

Tailscale identity headers are supplemental evidence only. The server accepts them only from the loopback Tailscale Serve proxy and still requires Maia authorization.

## Envelopes

Success:

```json
{
  "data": {},
  "meta": {
    "requestId": "req_01...",
    "revision": "rev_01...",
    "receiptId": "rcp_01..."
  }
}
```

Error:

```json
{
  "error": {
    "code": "revision_conflict",
    "message": "Factory revision changed after preview.",
    "retryable": false,
    "details": { "expected": "rev_10", "actual": "rev_11" },
    "requestId": "req_01...",
    "receiptId": "rcp_01..."
  }
}
```

## Metadata and health

| Method | Path | Auth | Result |
| --- | --- | --- | --- |
| `GET` | `/` | yes | Protocol/version summary and links. |
| `GET` | `/health/live` | no | Process liveness only. |
| `GET` | `/health/ready` | yes | Database, migrations, command admission, worker gateway. |
| `GET` | `/capabilities` | yes | Enabled transports, operation groups, versions, limits. |
| `GET` | `/schemas/{name}` | yes | Canonical JSON Schema. |
| `GET` | `/openapi.json` | yes | Generated HTTP contract. |
| `GET` | `/asyncapi.json` | yes | Generated event contract. |

## Canonical operation endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/operations` | List visible operation specs and CLI/voice metadata. |
| `GET` | `/operations/{operationId}` | Retrieve one operation spec. |
| `POST` | `/operations/{operationId}/execute` | Execute a query or bounded session action. Refuses consequential commands. |
| `POST` | `/operations/{operationId}/preview` | Validate/authorize a consequential command and create an expiring preview. |
| `GET` | `/previews/{previewId}` | Retrieve exact preview, digest, targets, revision, expiry, and policy decisions. |
| `POST` | `/previews/{previewId}/confirm` | Confirm the bound digest and apply idempotently. |
| `POST` | `/previews/{previewId}/cancel` | Cancel an unused preview. |
| `GET` | `/commands/{commandId}` | Inspect accepted asynchronous command state. |
| `GET` | `/receipts/{receiptId}` | Retrieve immutable command evidence. |

Execute request:

```json
{
  "input": {},
  "context": {
    "factoryId": "fac_maiaos"
  }
}
```

Preview response:

```json
{
  "data": {
    "id": "prv_01...",
    "operationId": "task.create",
    "normalizedInput": {
      "factoryId": "fac_maiaos",
      "title": "Implement factory list"
    },
    "targets": ["fac_maiaos"],
    "expectedRevision": "rev_42",
    "risk": "consequential",
    "effects": ["create durable task"],
    "policyDecisions": [{ "ruleId": "rule_owner_confirm", "result": "confirm" }],
    "digest": "sha256:...",
    "expiresAt": "2026-08-31T12:01:00Z"
  },
  "meta": { "requestId": "req_01...", "revision": "rev_42" }
}
```

Confirm request:

```json
{
  "digest": "sha256:...",
  "confirmation": {
    "kind": "explicit",
    "channel": "cli"
  }
}
```

The same `operationId` and input/output schemas drive `maia task create`, `client.task.create`, and the generated Realtime voice tool.

## Read-only projection endpoints

All collection routes support cursor pagination and documented filters. Singular routes return the current projection plus `revision`, `observedAt`, and freshness.

| Resource | Collection | Singular | Common filters |
| --- | --- | --- | --- |
| Fleet | `GET /fleet` | — | `include`, `freshWithin` |
| Nodes | `GET /nodes` | `GET /nodes/{id}` | `state`, `capability` |
| Factories | `GET /factories` | `GET /factories/{id}` | `state`, `repo`, `tag` |
| Swarms | `GET /swarms` | `GET /swarms/{id}` | `factoryId`, `state` |
| Agents | `GET /agents` | `GET /agents/{id}` | `factoryId`, `enabled`, `capability` |
| Assignments | `GET /assignments` | `GET /assignments/{id}` | `factoryId`, `taskId`, `state` |
| Skills | `GET /skills` | `GET /skills/{id}` | `factoryId`, `source`, `digest` |
| Rules | `GET /rules` | `GET /rules/{id}` | `factoryId`, `kind`, `enabled` |
| Routines | `GET /routines` | `GET /routines/{id}` | `factoryId`, `enabled` |
| Crons | `GET /crons` | `GET /crons/{id}` | `factoryId`, `enabled` |
| Tasks | `GET /tasks` | `GET /tasks/{id}` | `factoryId`, `state`, `priority` |
| Runs | `GET /runs` | `GET /runs/{id}` | `factoryId`, `taskId`, `state` |
| Sessions | `GET /sessions` | `GET /sessions/{id}` | `runId`, `provider`, `state` |
| Workers | `GET /workers` | `GET /workers/{id}` | `nodeId`, `profile`, `state` |
| Providers | `GET /providers` | `GET /providers/{id}` | `kind`, `state` |
| Models | `GET /models` | `GET /models/{id}` | `providerId`, `capability` |
| Devices | `GET /devices` | `GET /devices/{id}` | `state`, `lastSeenSince` |
| Receipts | `GET /receipts` | `GET /receipts/{id}` | `operationId`, `actorId`, `since` |
| Events | `GET /events` | `GET /events/{id}` | `type`, `subject`, `after` |

Projection endpoints never accept writes. Every app mutation calls an operation endpoint.

## Core schemas

### `Factory`

```text
id, slug, name, state
repoRef, configRevision, effectiveConfigDigest
admissionState, taskCounts, activeSwarmIds
policyRevision, observedAt, freshness, revision
```

States: `draft | active | held | disabled | archived | unknown`.

### `AgentDefinition`

```text
id, factoryId, name, revision, digest, enabled
role, capabilities[], modelPolicy, workerProfile
toolPolicy, skillRefs[], ruleRefs[], source
```

### `Task`

```text
id, factoryId, title, goal, acceptanceCriteria[]
state, priority, dependencyIds[], assignmentIds[]
activeRunId, latestReceiptId
createdAt, updatedAt, revision
```

States: `draft | admitted | blocked | queued | running | awaiting_input | evaluating | completed | failed | canceled | unknown`.

### `Run`

```text
id, taskId, assignmentId, attemptNumber, state
workerId, leaseId, sessionId, eventCursor
startedAt, settledAt, stopReason
artifactRefs[], receiptId, revision
```

States: `admitting | queued | starting | running | steering | interrupted | settling | completed | failed | canceled | uncertain`.

### `Session`

```text
id, runId, provider, providerSessionRef
state, model, thinkingLevel, contextUsage
lastEventAt, resumable, parentSessionId, revision
```

### `Worker`

```text
id, nodeId, profile, state, version
capabilities[], activeLeaseId, heartbeatAt
runtimeRoot, healthEvidence[], revision
```

States: `starting | ready | leased | draining | quarantined | offline | unknown`.

### `Preview`

```text
id, operationId, actorId, normalizedInput
targets[], expectedRevision, risk, effects[]
policyDecisions[], digest, createdAt, expiresAt
state
```

States: `open | confirmed | canceled | expired | superseded`.

### `Receipt`

```text
id, commandId, operationId, actor, channel
inputDigest, targetIds[], expectedRevision, acceptedRevision
idempotencyKeyHash, decision, eventRange, result
artifactRefs[], createdAt, signature
```

Decision: `accepted | rejected | conflicted | failed | reconciled`.

### `Event`

```json
{
  "id": "evt_01...",
  "cursor": "cur_0000042",
  "type": "run.state.changed",
  "occurredAt": "2026-08-31T12:00:00Z",
  "subject": { "type": "run", "id": "run_01..." },
  "factoryId": "fac_maiaos",
  "causationId": "cmd_01...",
  "correlationId": "tsk_01...",
  "revision": "rev_43",
  "data": {}
}
```

## Events and subscriptions

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/events?after=<cursor>` | Bounded event replay/polling. |
| `GET` upgrade | `/events/ws?after=<cursor>&type=<csv>&subject=<id>` | Resumable WebSocket subscription. |
| `GET` | `/runs/{runId}/events?after=<cursor>` | Run-scoped replay. |

Server messages:

- `event`: one canonical event.
- `snapshot-required`: cursor is too old; includes newest safe snapshot revision.
- `heartbeat`: transport liveness only.
- `error`: typed terminal or retryable stream error.

Clients persist the last committed cursor only after applying an event. A reconnect resumes from that cursor. The server never silently skips a gap.

## Device pairing and auth

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/auth/pairing-sessions` | Local/admin operation creates one-time pairing session. |
| `POST` | `/auth/pairing-sessions/{id}/claim` | Device presents one-time token and public key. |
| `POST` | `/auth/token` | Device challenge -> short-lived access token. |
| `POST` | `/auth/token/refresh` | Rotate an unexpired refresh credential. |
| `POST` | `/auth/logout` | Revoke current session. |

Pairing tokens are single-use, short-lived, and never accepted as API bearer tokens.

## Voice transport

Voice lifecycle is represented by canonical operations (`voice.start`, `voice.stop`, `voice.interrupt`). Media negotiation uses dedicated transport endpoints:

| Method | Path | Content | Purpose |
| --- | --- | --- | --- |
| `POST` | `/voice/sessions` | JSON | Execute `voice.start`; returns session and allowed operation toolset. |
| `POST` | `/voice/sessions/{id}/webrtc` | `application/sdp` | Exchange client SDP through server-side OpenAI Realtime call creation. |
| `GET` | `/voice/sessions/{id}` | JSON | Current voice projection. |
| `POST` | `/voice/sessions/{id}/interrupt` | JSON | Execute `voice.interrupt`; cancel response and clear output audio. |
| `POST` | `/voice/sessions/{id}/stop` | JSON | Execute `voice.stop` and close provider resources. |
| `GET` upgrade | `/voice/sessions/{id}/events` | WebSocket | Transcript, intent, preview, confirmation, and receipt events. |

The OpenAI API key never leaves the server. The server controls tool execution through the same operation registry used by CLI/API.

## A2A v1 surface

Maia implements A2A v1 using an official binding/SDK and advertises the exact interface in its Agent Card.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/.well-known/agent-card.json` | Standard basic Agent Card. |
| binding-defined | `/a2a/v1` | A2A v1 messages, tasks, artifacts, updates, and cancellation. |

The initial card advertises only capabilities backed by implemented Maia operations. Sensitive Factory skills belong in an authenticated extended card. A2A authentication is separate from owner/device API authorization.

## Status codes and error codes

| HTTP | Typical Maia codes |
| --- | --- |
| `400` | `invalid_input`, `unknown_operation`, `unsupported_protocol` |
| `401` | `authentication_required`, `token_expired` |
| `403` | `authorization_denied`, `policy_denied`, `confirmation_required` |
| `404` | `not_found` |
| `409` | `revision_conflict`, `idempotency_conflict`, `lease_conflict`, `already_owned` |
| `410` | `preview_expired`, `cursor_expired` |
| `422` | `config_invalid`, `target_ambiguous`, `capability_missing` |
| `429` | `budget_exceeded`, `capacity_exhausted`, `rate_limited` |
| `503` | `not_ready`, `provider_unavailable`, `authority_uncertain` |
| `500` | `invariant_failed` |

Error details must remain actionable without exposing secrets or invisible resources.

