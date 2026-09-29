# Providers and Login Architecture

Status: normative target architecture. External capability observations remain
time-sensitive and must be reverified by the conformance harness before an
adapter is enabled or released.

## Outcome

Maia exposes one small human authentication surface while keeping two fundamentally different runtime ports separate:

```text
maia login
  -> named Connection
       |
       +--> ModelProviderAdapter
       |      OpenAI Codex subscription
       |      OpenAI API
       |      Vercel AI Gateway
       |
       +--> AgentExecutorAdapter
       |      Cursor Cloud
       |
       +--> RealtimeVoiceAdapter
              OpenAI Realtime or Vercel AI Gateway
```

Codex and Vercel AI Gateway supply model inference to the native Maia Agent kernel. Cursor Cloud runs a complete hosted coding agent and is controlled by Maia Swarm through the common Agent Session interface. Treating Cursor as a raw model provider would hide incompatible lifecycle, rules, tools, artifacts, and authority semantics.

## Minimal public vocabulary

| Term       | Meaning                                                      |
| ---------- | ------------------------------------------------------------ |
| Connection | named secret-backed authentication profile for one adapter   |
| Model      | inference model available through a model Connection         |
| Executor   | native or hosted runtime capable of backing an Agent Session |

Login and provider configuration are one domain. The public CLI uses only `maia login`, `maia logout`, `maia connection`, and `maia model`. There is no separate `maia providers`, `maia cursor`, `maia codex-pool`, or `maia gateway` command tree.

The user and Project `.maia/config.jsonc` files may name allowed Connection or executor references, but they never own provider configuration or secrets. Providers resolves those references only from an admitted [shared Maia configuration snapshot](../../ARCHITECTURE.md#shared-maia-configuration); Node owns the corresponding secret-backed Connection records.

The Providers domain owns adapter semantics, authentication/refresh policy, capability discovery, external lifecycle mapping, and error normalization. Maia Node owns the durable public Connection record, encrypted secret binding, leases, revisions, events, and receipts. Provider code reaches those records only through registered Node operations; it never writes a second credential database.

Cross-domain IDs, events, receipts, artifacts, versioning, and generation are
defined in [Maia normative contracts](../reference/contracts.md). Secret-store,
identity, observability, retention, and incident behavior are defined in
[Maia operations](../operations.md).

## Connection records and credential lifecycle

```ts
interface ConnectionPublicV1 {
  readonly schemaVersion: "maia.connection.v1";
  readonly connectionId: string;
  readonly name: string;
  readonly ownerActorId: string;
  readonly projectGrants: ReadonlyArray<{
    readonly projectId: string;
    readonly capabilities: ReadonlyArray<
      "model-inference" | "agent-execution" | "realtime-voice"
    >;
    readonly expiresAt: string | null;
  }>;
  readonly adapter:
    "openai-codex" | "openai-api" | "vercel-ai-gateway" | "cursor-cloud";
  readonly transportCapabilities: ReadonlyArray<
    "model-inference" | "agent-execution" | "realtime-voice"
  >;
  readonly authMethod: "oauth" | "api-key" | "oidc";
  readonly adapterVersion: string;
  readonly policyRevision: number;
  readonly revision: number;
  readonly accountLabel: string | null;
  readonly providerTenantDisplayId: string | null;
  readonly enabled: boolean;
  readonly defaultFor: ReadonlyArray<"user" | `project:${string}`>;
  readonly credential: {
    readonly state:
      | "missing"
      | "valid"
      | "refreshing"
      | "expired"
      | "revoked"
      | "verification-failed";
    readonly expiresAt: string | null;
    readonly lastRotatedAt: string | null;
    readonly lastVerifiedAt: string | null;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface ConnectionSecretBindingInternal {
  readonly connectionId: string;
  readonly secretHandle: OpaqueNonSerializableSecretHandle;
  readonly bindingRevision: number;
}
```

Public/protocol records cannot represent a secret handle. The internal binding is injected only into the adapter layer and has no JSON/Effect Schema encoder. Display identifiers are HMAC-derived, non-reversible, and rotate with credential rotation; raw OAuth or API-key fingerprints are not exposed.

Credential lifecycle:

```text
missing -> valid -> refreshing -> valid
valid|refreshing -> expired|verification-failed
missing|valid|refreshing|expired|verification-failed -> revoked
revoked -> valid only through a new explicit login revision
```

A Connection-scoped refresh lease provides single-flight refresh across concurrent Sessions. Logout first disables new activation handles, revokes remotely when supported, atomically removes the local binding, marks the public record revoked, and emits a receipt. Existing activations follow their exact credential-handle expiry/cancellation policy; they never receive a newly logged-in account implicitly. Provider error bodies are normalized and redacted before persistence.

Connection names are unique per owner, not globally. Owner transfer, Project
grant, default selection, revoke, and logout are distinct operations. Transfer
requires both actors, removes old defaults/grants, rotates the binding, and
cannot occur with an active credential lease. Project configuration may refer
to a Connection only when its current grant includes the required capability.
Cross-owner and cross-Project denial tests are mandatory.

## Secret boundary

Credentials must not appear in:

- `.maia` project files or `AGENTS.md`;
- SQLite domain rows;
- prompts, Skills, context manifests, transcripts, artifacts, logs, events, or error messages;
- command arguments that shell history records;
- Agent definitions, Routines, receipts, A2A messages, or MCP context.

The first qualified managed backend is macOS Keychain. Keychain
locked/unavailable/reset are typed blocking states, not permission to fall back
silently. There is no managed-mode file or environment fallback in v1. Linux
and other platforms remain unsupported until a separately qualified backend
implements the same `SecretStore` contract. The opaque handle resolves only
inside the provider/executor boundary. One activation receives only the exact
credential required and it is never echoed.

API keys are read from an interactive hidden prompt or stdin. OAuth tokens and refresh tokens are stored separately per named Connection.

### Login ceremony

API-key login reads the key once from an interactive hidden prompt or bounded
stdin, verifies it with the selected adapter, writes Keychain before publishing
the Connection revision, and zeroes the input buffer. Keys are forbidden in
argv, environment, JSON outputs, and diagnostics.

OAuth uses Authorization Code with PKCE when the provider supports a loopback
callback and Device Authorization otherwise. Node creates a 32-byte state, PKCE
verifier/challenge, exact callback audience, five-minute expiry, and one login
challenge row. The browser callback accepts only loopback, exact state, exact
challenge, and one use. Device flow polling follows provider interval and
`slow_down`, stops at expiry/cancel, and never logs the user code after display.
The adapter verifies account/tenant identity and scopes before commit. State
replay, CSRF, callback-origin change, account mismatch, missing scope, MFA
cancel, timeout, and concurrent-login races have typed errors and fixtures.

## Multiple Codex accounts

OpenAI documents local Codex authentication through either ChatGPT subscription sign-in or an API key. Maia initially supports the subscription path as named `openai-codex` Connections, while preserving the official Codex authentication semantics. See [OpenAI Codex authentication](https://learn.chatgpt.com/docs/auth).

Example:

```text
codex-personal -> openai-codex -> ChatGPT account A
codex-work     -> openai-codex -> ChatGPT account B
```

Rules:

- each account has an independent token set and metadata record;
- Maia never rewrites shared Pi or Codex `auth.json` state;
- account selection is explicit in the Agent definition, Project policy, Routine, or CLI override, or comes from an explicit `connectionPool`;
- rotation is explicit, recorded and opt-in: a `rotate` pool chooses a member only at Session admission, from vendor-reported limit state; no private usage/quota endpoint is polled;
- optional fallback is an explicit ordered list and reuses the same operation/idempotency identity;
- authentication failure never triggers a different account unless the resolved policy explicitly permits it;
- account labels are user-provided metadata, not identity proof.

Amendment (v1): the `codex-cli` and `claude-code` executor adapters keep custody
in the vendor CLI's own config root (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`); Maia
stores only the root path and never reads the credential. Pools, resolution and
limit state are defined in the [external executor decision record](../maia-swarm/external-executors.md).

The installed official Pi AI package exposes Codex OAuth helpers such as `loginOpenAICodex`, while leaving credential storage to the caller. Maia may wrap those helpers after package-version, API, and license review, but Maia owns the login UI, Connection identity, secret storage, refresh supervision, and redaction.

## Vercel AI Gateway

Vercel AI Gateway is a model provider adapter. Its documented API is compatible with the OpenAI Responses API, supports API-key authentication and OIDC, and publishes a model catalog at `GET https://ai-gateway.vercel.sh/v1/models`. Model IDs use a `creator/model-name` form. See [AI Gateway](https://vercel.com/docs/ai-gateway), [authentication and BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok), [models and providers](https://vercel.com/docs/ai-gateway/models-and-providers), and [SDKs and APIs](https://vercel.com/docs/ai-gateway/sdks-and-apis).

Initial design:

- authenticate with one named API-key Connection;
- discover and cache the public model catalog with an expiry and last-refresh timestamp;
- use the official Pi OpenAI Responses-compatible boundary against `https://ai-gateway.vercel.sh/v1` where capability tests pass;
- store the full gateway model ID without inventing aliases;
- record provider, requested model, resolved model, usage, and safe routing metadata in events/receipts;
- do not add the Vercel AI SDK solely to reach the gateway;
- add OIDC only when Maia has a concrete Vercel execution environment that can mint it safely.

`ModelCatalogSnapshotV1` records Connection/adapter revision, provider ETag or
response digest, fetch/expiry times, pagination completion, every exact model
ID, lifecycle/deprecation state, region, modalities, context/output limits,
capability declarations, and price-card reference. TTL is one hour; refresh may
revalidate with ETag. A failed refresh keeps the prior snapshot displayable but
marks it stale and ineligible for new admission. Model aliases are not invented.
Removal or deprecation never changes a running activation; it blocks a future
one with a typed replacement diagnostic when the provider publishes one.

Provider routing, fallbacks, budgets, and BYOK are explicit policy. A Project may select an allowed Connection/model but cannot embed a key or broaden the operator allowlist.

### Capability evidence

A provider catalog is discovery data, not proof that Maia can safely use a capability. Admission requires a fresh record:

```ts
interface CapabilityEvidenceV1 {
  readonly schemaVersion: "maia.capability-evidence.v1";
  readonly connectionId: string;
  readonly connectionRevision: number;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly providerModelId: string;
  readonly discoveredAt: string;
  readonly testedAt: string;
  readonly expiresAt: string;
  readonly environment: string;
  readonly capabilities: {
    readonly inference: "verified" | "observed-only" | "unsupported";
    readonly functionCalling: "verified" | "observed-only" | "unsupported";
    readonly parallelFunctionCalling:
      "verified" | "observed-only" | "unsupported";
    readonly structuredOutput: "verified" | "observed-only" | "unsupported";
    readonly streaming: "verified" | "observed-only" | "unsupported";
    readonly realtimeAudio: "verified" | "observed-only" | "unsupported";
    readonly cancellation: "verified" | "observed-only" | "unsupported";
    readonly eventStreaming: "verified" | "observed-only" | "unsupported";
    readonly artifacts: "verified" | "observed-only" | "unsupported";
    readonly usageReporting: "verified" | "observed-only" | "unsupported";
    readonly dataResidency: "verified" | "observed-only" | "unsupported";
    readonly providerRetention: "verified" | "observed-only" | "unsupported";
  };
  readonly limits: {
    readonly maxInputTokens: number | null;
    readonly maxOutputTokens: number | null;
    readonly maxToolSchemaBytes: number | null;
    readonly maxParallelTools: number | null;
  };
  readonly probeSuiteDigest: `sha256:${string}`;
  readonly signedBy: string;
  readonly evidenceDigest: string;
}
```

Eligibility is the intersection of catalog declaration, tested adapter evidence, Project/operator policy, and requested operation. Expired or unknown evidence remains display-only and fails closed for tool use, external execution, or Realtime voice.

The conformance suite uses deterministic probe fixtures for streaming, schema
fidelity, malformed tool arguments, cancellation, usage, error redaction,
artifact limits, and requested data policy. Evidence expires after seven days,
immediately on Connection/adapter/model-policy revision, and on a failed probe.
The test runner signs the canonical evidence with the Control Node identity;
configuration text cannot self-attest a capability.

## Semantic evaluation provider

Semantic evaluation uses the [Node-owned Effect adapter](../maia-node/architecture.md#shared-semantic-evaluation),
not a speech capability or a second coordinator. The intended Jev/Gateway route
requires an approved, pinned evaluation-capable SDK/model closure; no installed
export, latency, cost or availability is assumed. An explicit model instance and
Connection prevent ambient global-provider selection or silent substitution.
Provider export policy binds the exact owner, source permissions, permitted data,
retention, budget and cancellation. Shared infrastructure does not share model
conversations, credentials or cross-owner result caches. Raw uncertainty semantics
and unknown usage must survive the adapter unchanged. Live calls and dependency
changes require separate approval.

Check the current [AI SDK evaluation reference](https://ai-sdk.dev/docs/reference/ai-sdk-core/evaluate),
[evaluation semantics](https://ai-sdk.dev/docs/ai-sdk-core/evaluation),
[Jev Gateway listing](https://vercel.com/ai-gateway/models/jev) and
[TypeSafe confidence guidance](https://docs.typesafe.ai/confidence.md) against the
exact installed version. These are provider references, not Maia qualification.

### Central model and effort selection

**R10 target.** One Node/Swarm-owned policy prepares coordinator and execution-worker
model calls. First filter the admitted catalog by capability, owner/export policy,
Connection health, explicit human pins and remaining budget. Jev may select or rank
eligible model/effort candidates using the request, bounded context manifest,
complexity and latency/cost policy. Node validates the result and freezes exact
Connection/model/version, supported effort, context digest and budget before the
call. Unsupported effort is rejected, not silently mapped to another setting.

Workers do not own independent routing, provider selection or evaluator clients.
Coordinators can propose setup changes but cannot bypass admission or silently
change an in-flight call. Record selection provenance, policy/rubric/source versions,
uncertainty and observed usage; estimated cost is not actual usage. Reuse decisions
only while all scope/freshness keys remain valid. Required dependency outages follow
[AI readiness and manual recovery](../operations.md#ai-dependency-outage-and-manual-recovery),
not an undocumented model fallback. Provider request/token quotas are ceilings,
not a measured Maia concurrency guarantee; Node also bounds queueing, calls and spend.

## Realtime voice provider

The voice cockpit uses a third port, `RealtimeVoiceAdapter`. It is neither a native Maia Agent inference session nor a hosted coding-agent executor. Desktop/mobile capture, focus, trusted confirmation, and renderer behavior are owned by [Desktop and mobile clients](../clients/architecture.md); this document owns only Connection, transport, token, provider, and data-policy boundaries.

Current official documentation establishes that:

- OpenAI Realtime supports low-latency audio sessions and function/MCP tools with JSON Schema inputs: [OpenAI Realtime API](https://platform.openai.com/docs/api-reference/realtime);
- xAI's Speech-to-Speech API documents function calling, web/X/collection search, remote MCP, and custom functions: [xAI Speech to Speech](https://docs.x.ai/developers/models/speech-to-speech);
- Vercel AI Gateway currently routes realtime voice from OpenAI and xAI, with tool calls, through beta AI SDK 7 APIs: [Vercel realtime voice announcement](https://vercel.com/changelog/realtime-voice-speech-and-transcription-now-supported-on-ai-gateway) and [AI SDK 7](https://vercel.com/changelog/ai-sdk-7).

Therefore xAI realtime is not excluded for lack of tools. It must still pass Maia's capability tests for schema fidelity, tool-call correlation, interruption, error mapping, latency, and confirmation replay before it becomes selectable.

Initial connection choices:

1. direct OpenAI API-key Connection for OpenAI Realtime; or
2. Vercel AI Gateway API-key Connection for a supported OpenAI or xAI realtime model.

No realtime model ID is hard-coded in the architecture. `maia model list --capability realtime-voice` discovers the current catalog and reports capability evidence. A model becomes eligible only after a tested capability record says it supports client-driven function calls.

Vercel's realtime support is currently beta and its AI SDK 7 APIs are experimental. Adding `ai`, `@ai-sdk/gateway`, or `@ai-sdk/react` requires an explicit dependency decision when the voice vertical slice begins. The transport stays behind `RealtimeVoiceAdapter` so a direct provider implementation remains possible.

```ts
interface RealtimeVoiceAdapter {
  readonly adapterId: string;
  readonly verify: (
    connection: ResolvedConnection,
  ) => Effect.Effect<Verification, VoiceProviderError>;
  readonly listModels: (
    connection: ResolvedConnection,
  ) => Effect.Effect<
    ReadonlyArray<RealtimeModelDescriptor>,
    VoiceProviderError
  >;
  readonly mintClientSession: (
    request: VoiceSessionRequest,
  ) => Effect.Effect<EphemeralVoiceSession, VoiceProviderError>;
  readonly normalizeEvent: (
    event: unknown,
  ) => Effect.Effect<VoiceEvent, VoiceProtocolError>;
}
```

Before token minting Node resolves `VoiceDataPolicyV1`: allowed provider/region, external transmission notice and consent version, provider-retention mode, Maia transcript policy, redaction policy digest, forbidden content classes, tool allowlist, concurrency/rate budget, and maximum Session duration. Only the policy digest and consent/receipt metadata persist. If a Connection cannot attest the policy, minting fails.

```ts
interface VoiceDataPolicyV1 {
  readonly schemaVersion: "maia.voice-data-policy.v1";
  readonly allowedProvider: "openai" | "xai" | "vercel-ai-gateway";
  readonly allowedRegion: string;
  readonly providerRetention:
    "no-training-required" | "provider-default-disclosed";
  readonly maiaTranscript: "ephemeral" | "redacted-opt-in";
  readonly rawAudioRetention: false;
  readonly redactionPolicyDigest: string;
  readonly forbiddenContentClasses: ReadonlyArray<string>;
  readonly allowedVoiceActions: ReadonlyArray<
    "ask" | "status" | "preview" | "confirm"
  >;
  readonly maxConcurrentSessions: number;
  readonly maxSessionDurationMs: number;
  readonly consentVersion: string;
}
```

Voice for a scoped coordinator inherits that coordinator's discovery ceiling,
not the human client's entire portfolio. Target switching rebinds/rebuilds the
provider conversation and fences late audio/tool results; it must not carry one
Project's private rolling summary into another. Global/Workspace mediation and
explicit permitted summaries are defined by the
[ownership contract](../maia-swarm/architecture.md#coordinator-ownership-and-visibility).
Speech recognition/synthesis and shared Jev routing judgments stay separate;
manual voice/media controls do not require AI routing to be available.
Already exported context cannot be recalled from a provider by a local reset.

Token minting authorizes exact actor, device/client Session, target Maia Session,
Connection/model, origin/audience, voice tool manifest, data policy, TTL, and
`voiceSessionId`. The target may be a global, Workspace/Project coordinator,
worker or ordinary Session under its actual grants; switching targets requires
explicit rebinding, never trusting a new model-supplied identifier. The transport-only token is excluded from every public DTO/event/log, is issuance-rate-limited, revocable, and cannot override model or tools. Reconnect creates a new token and invalidates pending confirmation ceremonies.

The authenticated client first calls `voice.session.start`. Node returns a
single-use `voiceTransportTicketId`, selected transport (`webrtc` preferred,
`websocket` fallback), endpoint origin, expiry no longer than 60 seconds, and a
broker channel bound to the current device/client Session. The ephemeral
provider token is delivered once over that authenticated broker channel and is
never placed in a CLI JSON envelope, URL, event, log, or mobile deep link. The
provider validates the exact origin/audience. Ticket use, timeout, client close,
revoke, or reconnect invalidates it.

WebRTC requires DTLS-SRTP and provider-supported ephemeral credentials.
WebSocket requires TLS, origin allowlist, 16 KiB control frames, bounded audio
frames, and the same ticket. CORS denies every origin not bound in the ticket.
One device may hold at most two active voice Sessions and an actor at most four.

Normalized events use:

```ts
interface VoiceEventV1 {
  readonly schemaVersion: "maia.voice-event.v1";
  readonly voiceSessionId: string;
  readonly sequence: number;
  readonly providerEventId: string;
  readonly conversationTurnId: string | null;
  readonly toolCallId: string | null;
  readonly kind:
    | "audio.started"
    | "audio.stopped"
    | "transcript.partial"
    | "transcript.corrected"
    | "response.delta"
    | "tool.requested"
    | "tool.result"
    | "interrupted"
    | "error"
    | "closed";
  readonly observedAt: string;
  readonly contentClassification: string;
  readonly payload: VoiceEventPayloadByKind[VoiceEventV1["kind"]];
}

type VoiceEventPayloadByKind = {
  readonly "audio.started": {
    readonly codec: "pcm16" | "opus";
    readonly sampleRateHz: number;
  };
  readonly "audio.stopped": { readonly durationMs: number };
  readonly "transcript.partial": {
    readonly text: string;
    readonly revision: number;
    readonly final: false;
  };
  readonly "transcript.corrected": {
    readonly text: string;
    readonly revision: number;
    readonly replacesRevision: number;
    readonly final: boolean;
  };
  readonly "response.delta": { readonly text: string };
  readonly "tool.requested": {
    readonly action: "ask" | "status" | "preview" | "confirm";
    readonly inputDigest: string;
  };
  readonly "tool.result": {
    readonly action: string;
    readonly receiptId: string | null;
    readonly resultDigest: string;
  };
  readonly interrupted: {
    readonly by: "client" | "provider" | "policy";
    readonly reason: string;
  };
  readonly error: {
    readonly code: string;
    readonly retryable: boolean;
    readonly safeMessage: string;
  };
  readonly closed: {
    readonly reason: "client" | "provider" | "expired" | "revoked" | "error";
  };
};
```

Payload text is at most 16 KiB, safe messages at most 2 KiB, and audio metadata
contains no audio bytes. Normalization validates event/tool schemas,
deduplicates provider IDs, orders by one voice Session sequence, supports a
reconnect cursor, and links tool results to Maia receipt IDs. A sequence gap
forces provider snapshot/reconciliation; out-of-order or malformed events do
not reach the bound target Session. Partial transcript corrections can never
reuse an earlier confirmation.

The following Administrator-only sketch predates the R7 same-Session text/voice
target. Before implementing R7, the protocol owner must freeze a compatible
exact-target binding and shared client-command/turn identity across both input
modes; do not reinterpret an existing Administrator ID as arbitrary authority.
Non-Maia voice targets remain blocked under this old sketch until that compatible
binding and owner-isolation tests exist. `projectHint` is never an owner grant or
a way to discover another scope. It is not a requirement for typed messages to
create a voice transport/session.

```ts
interface VoiceTurnV1 {
  readonly voiceSessionId: string;
  readonly conversationTurnId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly administratorSessionId: string;
  readonly projectHint: string | null;
  readonly transcriptRevision: number;
  readonly utteranceDigest: `sha256:${string}`;
  readonly routedMessageId: string | null;
  readonly activationId: string | null;
  readonly state:
    | "capturing"
    | "routing"
    | "waiting"
    | "responding"
    | "interrupted"
    | "completed"
    | "failed";
  readonly createdAt: string;
  readonly deadline: string;
}
```

Routing waits at most 30 seconds for an initial target Session response. Longer
work returns an acknowledgement and continues through the durable Session.
Barge-in interrupts provider response audio, not that Session or a consequential
effect. Backpressure drops superseded audio deltas before text or tool lifecycle
evidence. Typed messages use ordinary Session operations without voice setup;
a voice turn references the same target-bound command identity so a fallback or
racing finalization cannot duplicate its send.

Transcript opt-in is an actor/device/consent-version grant with exact policy,
purpose, expiry, and withdrawal operation. Withdrawal prevents new persistence
and schedules existing eligible transcript content for purge while preserving
minimum receipt/tombstone metadata. Redaction occurs before storage; redaction
failure keeps the transcript ephemeral and marks the turn evidence degraded.
Disconnect discards partial audio and stores only a final redacted transcript
revision when consent and policy permit it. Deliberately submitted messages and
normalized operations follow the target Session's disclosed retention policy;
this does not opt the user into saving passive transcripts or partial dictation.

The adapter issues short-lived client credentials, normalizes audio/text/tool events, and never owns Swarm authority. High-level routing and confirmation ownership are in [Maia Swarm](../maia-swarm/architecture.md#voice-cockpit-orchestration); durable token/session evidence is in [Maia Node](../maia-node/architecture.md).

Voice connection lifecycle is explicit:

```text
requested -> authorized -> token-minted -> connecting -> active
connecting|active -> reconnecting -> token-minted|closed
active -> stopping -> closed
requested|authorized|token-minted|connecting|active|reconnecting -> failed|revoked|expired
```

Every edge binds the voice Session revision and client identity. Reconnect mints a new audience/origin-scoped token and invalidates pending confirmation ceremonies. `closed`, `failed`, `revoked`, and `expired` are terminal provider-transport states; they do not change the bound durable Maia Session lifecycle.

Voice confirmation requires a trusted authenticated client view distinct from
provider audio and transcript content. It displays operation, exact targets,
revisions, normalized change summary, risk, expiry, and actor/device. The human
uses a local button, biometric, or typed confirmation; spoken words, model tool
calls, replayed audio, and provider UI never generate proof. The client calls
`confirmation.issue` and `confirmation.consume` over its Maia-authenticated
channel. CSRF/session-fixation, stolen ticket, replay, transcript correction,
client reconnect, policy drift, revision drift, and expiry tests must fail
closed. A text/CLI confirmation path is always available for accessibility and
provider outage.

## Cursor Cloud executor

Cursor documents an official TypeScript SDK package, `@cursor/sdk`, that exposes local and cloud agent modes through the same client API; current documentation lists Node.js 22.13 or newer. Maia uses only cloud mode because Cursor local mode would duplicate the native Maia harness. See [Cursor TypeScript SDK](https://cursor.com/docs/sdk/typescript) and [Cloud Agents](https://cursor.com/docs/cloud-agent).

The observed SDK/API surface includes creating and resuming agents, listing/getting agents and runs, sending prompts, streaming normalized events, waiting, cancelling, reading conversations/artifacts/usage, and archive/unarchive/delete operations. Cloud identity distinguishes an Agent ID such as `bc-...` from a Run ID such as `run-...`; one active run per cloud Agent may produce a busy conflict. See [Cursor Cloud Agent API endpoints](https://cursor.com/docs/cloud-agent/api/endpoints).

These are time-sensitive external capabilities and must be contract-tested against the supported SDK version before implementation or release claims.

### Common Session mapping

| Maia operation                    | Cursor adapter behavior                                               |
| --------------------------------- | --------------------------------------------------------------------- |
| `session.start`                   | create Cursor cloud Agent and first Run; preserve Maia and Cursor IDs |
| `session.show`                    | refresh remote Agent/Run and project normalized status                |
| `session.send`                    | create another Run on the exact remote Agent when idle                |
| `session.events` / `session.wait` | stream or poll remote run updates with bounded cursor/state mapping   |
| `session.stop`                    | request run cancellation and observe terminal state                   |
| `session.archive`                 | archive the remote Agent when supported; never imply deletion         |

Cursor status and artifacts are provider-owned observations. Maia records `observedAt`, remote IDs, raw provider status code where safe, normalized status, and whether the projection may be stale.

The adapter version owns an exhaustive raw-status lookup; unknown raw values always normalize to `reconciling`, never to success. The minimum Cursor mapping is:

| Provider observation                                                | Maia Session / activation projection                                                    | Terminal evidence and next action                                           |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| create accepted with Agent ID but no Run yet                        | Session `starting`, activation `starting`                                               | poll exact Agent and Runs; never create again                               |
| queued or pending Run                                               | Session `queued`, activation `assigned`                                                 | preserve remote Agent/Run IDs and poll cursor                               |
| running Run                                                         | Session `running`, activation `running`                                                 | stream from persisted provider cursor; poll after any gap                   |
| waiting for provider/user input                                     | Session `waiting`, activation `running`                                                 | emit typed interaction when provider exposes the requirement                |
| successful/completed Run                                            | Session `idle` for reusable/home Agent, otherwise `completed`; activation `succeeded`   | fresh terminal Run plus result/conversation identity                        |
| failed Run                                                          | Session `failed`, activation `failed`                                                   | fresh terminal Run with safe normalized error                               |
| cancelled Run                                                       | Session `cancelled` or reusable Session `idle`; activation `cancelled`                  | fresh terminal cancellation observation                                     |
| busy conflict with active Run                                       | Session unchanged; requested activation `blocked`                                       | return exact active Run identity; caller may wait or stop explicitly        |
| stream ended or observation older than adapter freshness bound      | keep last lifecycle with `stale: true`, activation `reconciling`                        | resume from cursor, then bounded exact poll                                 |
| request timeout after create/send and remote identity not recovered | Session/activation `outcome-unknown`                                                    | block repeat; reconcile by idempotency key, Agent identity, and Run history |
| remote Agent missing/deleted unexpectedly                           | Session `reconciling`, then `outcome-unknown` unless deletion evidence is authoritative | never recreate under the same command ID                                    |
| unknown provider status                                             | Session/activation `reconciling`                                                        | record safe raw code and fail adapter conformance until mapped              |

Provider cursors are opaque and scoped to the exact remote Agent/Run. A cursor gap forces a fresh exact object read before streaming resumes. Terminal projections require an observation newer than the last accepted mutation and the expected remote identity; cached list results are insufficient.

`session.start` for Cursor is a consequential third-party dispatch. Its resolved request includes exact repository URL/ID and base ref, provider environment ID, model, workspace/branch policy, setup policy, network/MCP allowlist, approved provider-owned secret references, outbound-data classification, artifact-import policy, and `autoCreatePr: false` by default. Maia secret handles are never passed to Cursor. Branch push, PR creation, archive, and delete are separate risk-classed operations; PR creation requires explicit preview/confirmation.

```ts
interface ExternalSessionStartV1 {
  readonly schemaVersion: "maia.external-session-start.v1";
  readonly operationId: "session.start";
  readonly commandId: string;
  readonly providerIdempotencyKey: string;
  readonly agentSessionId: string;
  readonly projectId: string;
  readonly actorId: string;
  readonly sourceGrantDigest: `sha256:${string}`;
  readonly agentSnapshotDigest: string;
  readonly capabilityEvidenceDigest: string;
  readonly repository: {
    readonly repositoryId: string;
    readonly url: string;
    readonly baseRef: string;
  };
  readonly environmentId: string;
  readonly environmentCleanupPolicy:
    "delete-on-terminal" | "retain-until-expiry";
  readonly environmentExpiresAt: string;
  readonly modelId: string;
  readonly branchPolicy: "isolated-provider-branch" | "read-only";
  readonly branchName: string | null;
  readonly autoCreatePr: false;
  readonly allowedMcpServers: ReadonlyArray<string>;
  readonly providerSecretBindings: ReadonlyArray<string>;
  readonly outboundDataPolicyDigest: string;
  readonly artifactImportPolicyDigest: string;
  readonly deadline: string;
}
```

The receipt records the attested and unavailable native Maia guarantees. Admission fails when the Project requires a sandbox, confirmation, tool, repository, network, or data-retention guarantee that the current Cursor capability evidence cannot enforce.

Remote event reconciliation deduplicates `(cursorAgentId, cursorRunId, providerEventId)`, preserves provider cursors and `observedAt`, and uses bounded stream reconnect followed by polling with backoff. A busy conflict is `blocked` with the exact active Run; it is not silently retried. Network uncertainty after create/send enters Maia `reconciling` and queries remote identity/run history before any repeat. Remote deletion, missing identity, cancellation ambiguity, rate limiting, and archive inconsistency remain explicit observed states or `outcome-unknown` until reconciled.

Artifact metadata stores an expiring provider reference and classification. Bytes/URLs are imported only when Project retention policy authorizes a bounded redacted copy.

The Cursor adapter pins one exact `@cursor/sdk` version in the lockfile and
records SDK/API version in every capability and effect record. Upgrade requires
the replay/conformance corpus, live opt-in smoke test, cache invalidation,
migration notes, and rollback to the prior adapter. Unsupported API status or
missing remote idempotency support blocks create; Maia does not emulate safety
with a blind retry.

Repository authorization proves the provider identity may read the exact
repository and base ref before create. Branch name is deterministic from
Project/Session, checked for collision, and never force-pushed. Environment
cleanup is a tracked remote effect. PR creation, archive, unarchive, and delete
use separate operation IDs; delete is destructive, cannot be implied by
`session.archive`, and is excluded from v1 until its own artifact/branch/receipt
contract is implemented.

Imported artifacts use the common artifact scanner: HTTPS and SSRF validation,
digest verification, media/size quotas, archive traversal rejection,
credential/malware scan, provenance, retention, and tombstone cleanup. A failed
scan leaves only redacted provider metadata and blocks download.

### Prompt and authority boundary

Cursor Cloud has its own repository/dashboard Rules, Skills, hooks, MCP, environment, and security behavior. Maia must not claim that native Maia system-prompt injection, `AGENTS.md` resolution, tool schemas, or mutation confirmation automatically govern a Cursor Agent.

An Agent definition targeting Cursor declares required guarantees. Validation rejects guarantees the adapter cannot enforce. Repository instructions may still be present in the checked-out repository and observed by Cursor according to Cursor's own documented behavior, but Maia reports this as an external executor capability, not a native enforcement claim.

## Adapter interfaces

```ts
interface ModelProviderAdapter {
  readonly adapterId: string;
  readonly authenticate: (
    request: LoginRequest,
  ) => Effect.Effect<LoginResult, LoginError>;
  readonly verify: (
    connection: ResolvedConnection,
  ) => Effect.Effect<Verification, ProviderError>;
  readonly listModels: (
    connection: ResolvedConnection,
  ) => Effect.Effect<ReadonlyArray<ModelDescriptor>, ProviderError>;
  readonly openInference: (
    request: InferenceRequest,
  ) => Effect.Effect<InferenceStream, ProviderError, Scope.Scope>;
}

interface AgentExecutorAdapter {
  readonly adapterId: string;
  readonly verify: (
    connection: ResolvedConnection,
  ) => Effect.Effect<Verification, ExecutorError>;
  readonly start: (
    request: ExternalSessionStart,
  ) => Effect.Effect<ExternalSessionProjection, ExecutorError>;
  readonly show: (
    identity: ExternalIdentity,
  ) => Effect.Effect<ExternalSessionProjection, ExecutorError>;
  readonly send: (
    request: ExternalSessionSend,
  ) => Effect.Effect<ExternalRunProjection, ExecutorError>;
  readonly events: (
    request: ExternalEventsRequest,
  ) => Effect.Effect<ExternalEventStream, ExecutorError, Scope.Scope>;
  readonly stop: (
    request: ExternalSessionStop,
  ) => Effect.Effect<ExternalSessionProjection, ExecutorError>;
}
```

These interfaces are capability ports, not direct SDK re-exports. Provider-specific types remain inside adapters.

## Provider attempts, errors, usage, and cost

Every provider or executor call creates `ProviderAttemptV1` before dispatch:

```ts
interface ProviderAttemptV1 {
  readonly providerAttemptId: string;
  readonly operationId: string;
  readonly activationId: string | null;
  readonly effectId: string | null;
  readonly connectionId: string;
  readonly connectionRevision: number;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly requestedModelId: string | null;
  readonly resolvedModelId: string | null;
  readonly providerRequestId: string | null;
  readonly reservationId: string;
  readonly inputDigest: `sha256:${string}`;
  readonly attemptNumber: number;
  readonly state:
    | "planned"
    | "dispatched"
    | "streaming"
    | "succeeded"
    | "failed"
    | "outcome-unknown"
    | "reconciling";
  readonly firstOutputAt: string | null;
  readonly terminalAt: string | null;
}
```

Normalized errors use stable codes:

```text
authentication_failed | authorization_failed | invalid_request
model_unavailable | capability_unavailable | rate_limited | quota_exhausted
budget_exhausted | timeout_before_dispatch | timeout_after_dispatch
transport_failed | provider_internal | content_rejected | cancelled
outcome_unknown | protocol_violation
```

`ProviderErrorV1` contains code, safe message, retryability, `retryAfterMs`,
provider safe request ID, attempt ID, and redacted evidence digest. Raw bodies,
headers, tokens, account identifiers, and stack traces are adapter-private.
Mapping snapshots are versioned and fuzzed for secret leakage. `Retry-After` is
bounded to one second through one hour.

`PriceCardV1` is immutable and records provider, model, region, currency,
effective time, input/output/cached/reasoning token prices in integer micros,
source digest, and verification time. Admission reserves against one price-card
digest. `UsageV1` records monotonic token classes, provider-reported cost when
available, Maia-calculated cost, and reconciliation state. Provider usage can
increase a settlement but never reduce an already observed monotonic counter.
Missing or late usage follows the reservation rules in the Swarm architecture.

Provider health exposes last verification, capability/model-catalog expiry,
rate-limit observations, circuit state, recent attempt outcomes, usage lag, and
spend by authorized scope. Account IDs never become metric labels.

Provider and external-executor adapters publish through Node's observation
plane, never through an adapter-specific WebSocket exposed to applications.
Attempt creation/state, fallback, rate limit, terminal outcome, usage, spend,
and reconciliation are authoritative observations. Raw token/audio/provider
frames are not logs. Text/audio progress is normalized into bounded diagnostic
chunks and may be coalesced; the final message/artifact, tool-call identity,
usage settlement, and terminal state still commit authoritatively.

One upstream stream or poller serves the exact provider attempt regardless of
the number of Maia subscribers. Applications and Swarm observe the normalized
Node feed. Subscriber disconnect, slow mobile clients, exporters, or optional
evaluation processors cannot slow the provider socket or worker. If the
diagnostic lane saturates, Node emits an `observation.gap` and preserves the
final authoritative result. Provider callback/poll cursors remain adapter
evidence and never substitute for Maia observation cursors.

## Selection and fallback

Resolution order is deterministic:

1. explicit CLI Connection/model override;
2. exact Routine override allowed by Project policy;
3. Agent definition Connection/model;
4. Project default;
5. user default;
6. Maia default only when it resolves to one unambiguous enabled Connection.

Ambiguous defaults fail with candidate IDs. No “first account found” behavior is allowed.

Fallback is off by default. When enabled, policy lists exact Connection IDs and failure classes eligible for fallback:

- a verified pre-dispatch failure may select the next allowed Connection;
- a verified no-output transport failure may retry with a new attempt in the same operation lineage;
- after any emitted token, tool call, external effect, or outcome-unknown, fallback is forbidden until reconciliation.

Authorization, invalid request, policy denial, budget exhaustion, and outcome-unknown never fall through. Events record Connection ID, attempt number, and lineage without account secrets.

Each fallback candidate gets a new provider attempt but keeps activation,
operation, command, normalized input, and reservation lineage. Backoff is full
jitter from one second, capped at 30 seconds and three attempts. Any token,
tool-call request, external dispatch, or unresolvable provider request ID closes
fallback eligibility. Rate limits may fall through only when the policy names
that exact Connection and remaining reservation covers the next price card.

## JSON safety example

```json
{
  "schemaVersion": "maia.cli.v1",
  "operationId": "connection.show",
  "requestId": "req_01...",
  "ok": true,
  "data": {
    "connection": {
      "schemaVersion": "maia.connection.v1",
      "connectionId": "connection_01...",
      "name": "codex-personal",
      "adapter": "openai-codex",
      "transportCapabilities": ["model-inference"],
      "authMethod": "oauth",
      "adapterVersion": "pinned-at-build",
      "policyRevision": 2,
      "revision": 4,
      "accountLabel": "Personal",
      "providerTenantDisplayId": "acct_hmac_01...",
      "enabled": true,
      "credential": {
        "state": "valid",
        "expiresAt": "2026-09-01T11:00:00.000Z",
        "lastRotatedAt": "2026-09-01T09:00:00.000Z",
        "lastVerifiedAt": "2026-09-01T10:00:00.000Z"
      },
      "createdAt": "2026-09-01T09:00:00.000Z",
      "updatedAt": "2026-09-01T10:00:00.000Z"
    }
  },
  "meta": {
    "generatedAt": "2026-09-01T10:00:00.000Z",
    "surface": "cli",
    "pagination": null,
    "warnings": []
  },
  "receipt": null,
  "error": null
}
```

No token, refresh token, API key, authorization header, secret path, or raw provider response is returned.

## Adapter compatibility and conformance

Each adapter manifest pins package/API versions, Node runtime range, supported
auth methods, operation/capability set, schema digest, known limitations,
upgrade-from versions, and rollback version. Build and startup refuse an adapter
whose package version differs from the manifest. Capability evidence is
invalidated on any adapter or dependency change.

CI runs deterministic fake-provider suites for every lifecycle/error state and
a replay corpus of sanitized real protocol shapes. Opt-in live smoke tests cover
login verification, one bounded inference or remote Session, cancellation,
usage, event cursor recovery, and logout without persisting provider content.
Voice live tests additionally cover reconnect, barge-in, tool correlation, and
token revocation. Cursor tests cover create uncertainty, busy state, follow-up,
cancel, artifacts, environment cleanup, and SDK upgrade. Live evidence is
redacted and expires after 30 days.

## Delivery plan

### Slice 1: Connection store and CLI

- Define Connection, login challenge, verification, and redacted output schemas.
- Add secret-store abstraction and fake deterministic test layer.
- Implement `login`, `logout`, `connection list/show/test`, and JSON outputs.

### Slice 2: multiple Codex Connections

- Wrap the reviewed official OAuth boundary.
- Isolate refresh and storage by Connection ID.
- Add explicit selection, ambiguity failure, expiry, revoke/logout, and concurrent-login tests.

### Slice 3: Vercel AI Gateway

- Add API-key login and verification.
- Add catalog discovery/cache and Responses compatibility tests.
- Add explicit model selection, usage projection, and provider-error normalization.

### Slice 4: provider policy

- Add user/Project/Agent allowlists and deterministic precedence.
- Add explicit ordered fallback with idempotency and receipt reconciliation.
- Keep credentials out of all projections and prompt/context paths.

### Slice 5: Cursor Cloud

- Review and add the official SDK dependency only with explicit approval.
- Implement start/show/send/events/wait/stop mapping.
- Preserve dual identities, normalize statuses/events/usage/artifacts, handle busy conflicts, and expose unsupported guarantees.

### Slice 6: realtime voice Connection

- Add direct OpenAI API-key and Vercel Gateway realtime capability discovery.
- Review AI SDK 7 beta dependencies without coupling them to MaiaAgentKernel.
- Implement short-lived token minting and normalized audio/text/tool events.
- Capability-test OpenAI and xAI tool calling before enabling a model.
- Keep raw audio ephemeral and transcript retention opt-in.

## Acceptance gates

- Two Codex accounts can be logged in, listed, selected, refreshed, and logged out independently.
- No operation mutates Pi/Codex ambient auth files.
- Vercel Gateway model listing and one inference pass contract tests without a provider-specific CLI.
- Cursor Sessions use the common Agent Session CLI and preserve both identities.
- Voice can attach to the durable Swarm Administrator Session and tool calls pass through normal SDK authority.
- Credential scans cover CLI JSON, logs, events, receipts, transcripts, context manifests, and errors.
- Selection and fallback are deterministic and fail closed on ambiguity or outcome-unknown.
