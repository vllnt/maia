# Protocol boundaries

Status: proposed integration policy.

MaiaOS uses open protocols where they fit and keeps proprietary semantics only for its owner control plane.

## Boundary matrix

| Boundary | Protocol | Owns | Does not own |
| --- | --- | --- | --- |
| Human/client -> Maia | Maia operation contract over HTTP/WS | authorization, preview, confirmation, CAS, receipts, projections | agent internals |
| Agent -> agent | A2A v1.0 | discovery, messages, tasks, contexts, artifacts, updates, cancellation | Maia worker leases, Factory policy, owner confirmation |
| Agent -> tools/context | MCP | tool/resource discovery and invocation | durable Factory task truth |
| Maia -> coding executor | official Pi SDK packages | model/tool session execution, prompt, steer, follow-up, abort, session events | fleet authority, scheduling, policy, receipts |
| Voice -> Maia | generated Realtime function tools | natural-language selection of canonical operations | direct shell or database mutation |

## A2A v1.0

The initial implementation targets the latest released A2A v1.0 specification and uses official generated types/SDK support rather than hand-maintained wire models.

Maia exposes:

- `GET /.well-known/agent-card.json`;
- one authenticated A2A v1 interface advertised in `supportedInterfaces`;
- skills only for operations that are implemented and authorized;
- streaming only after ordering, reconnect, and conformance tests pass;
- an authenticated extended Agent Card for sensitive Factory capabilities.

### Inbound mapping

| A2A object | Maia object |
| --- | --- |
| Agent Card + skill | trusted Peer + Capability revision |
| `Message.messageId` | ingress idempotency source |
| `contextId` | opaque external context binding |
| server-generated A2A `taskId` | `A2ATaskBinding.externalTaskId` |
| accepted A2A Task | exactly one durable Maia Task |
| Task status update | projection of committed Maia events |
| Artifact/Part | content-addressed Maia ArtifactRef with media type |
| Cancel Task | policy-checked exact `task.cancel` operation |

An A2A task never directly creates a worker, Pi session, or lease. The normal Maia admission path decides whether and how to execute it.

### Outbound mapping

1. Resolve a trusted peer and verified Agent Card digest.
2. Validate that the declared skill and modality match the request.
3. Preview the exact outbound message, data/files, destination, policy, and expected cost.
4. Confirm through the canonical Maia operation.
5. Reuse `messageId` and Maia idempotency key across retries.
6. Persist the external task/context IDs and stream events into the local task lineage.

### Piloting capabilities

Initial Maia Agent Card skills should be narrow:

- `fleet.observe`: read current Fleet/Factory/Run projections.
- `factory.delegate`: propose a bounded task to one Factory.
- `task.watch`: stream or retrieve an exact accepted task.
- `artifact.publish`: return a typed artifact for an exact task.

No initial skill grants arbitrary shell, whole-fleet mutation, secret access, peer registration, policy editing, or worker control.

### Why A2A is not Maia's internal bus

A2A deliberately supports opaque, independent agents. It does not define Maia's owner confirmation, Factory revisions, worker leases, exact mutation receipts, cron authority, or event-store transaction. Using it internally for those concerns would create missing semantics and duplicate truth.

## MCP

MCP is the tool/context edge. Maia may expose or consume MCP servers, but:

- each server/tool is allowlisted by Factory/Agent revision;
- tool schemas and provenance are recorded;
- MCP results are untrusted inputs;
- MCP cannot create durable Maia tasks except by requesting a canonical operation through an authorized adapter;
- remote MCP credentials never enter Agent Cards or `.maia` files.

## Official Pi SDK packages

Use only the official `badlogic/pi-mono` packages published under `@mariozechner`, initially:

- `@mariozechner/pi-coding-agent` for `createAgentSession`, runtime/session control, tools, events, and resource loading;
- `@mariozechner/pi-agent-core` only when an API is not re-exported by the coding-agent package;
- `@mariozechner/pi-ai` for official model/provider types when required;
- no forked Pi package in production dependencies.

Prefer the highest-level official API. Do not couple Maia to Pi TUI internals. Wrap all Promise/event APIs in Effect services, scopes, queues, streams, schedules, and typed errors.

The Pi adapter supplies explicit:

- `cwd` and isolated `agentDir`;
- `AuthStorage`, `ModelRegistry`, `SessionManager`, and resource loader;
- approved tools and custom tools;
- session event subscription and resubscription after runtime replacement;
- deadlines, interruption, and finalization.

Do not inherit default global discovery when creating managed workers.

## Effect-first implementation

Effect is the default application runtime across CLI, server, worker, SDK, connection runtime, configuration, tests, and non-visual app logic.

Prefer official Effect packages for:

- typed effects, layers, scopes, queues, refs, schedules, streams, and structured concurrency;
- Schema and encoding/decoding at every boundary;
- Config and redacted secrets;
- Platform HTTP, filesystem, command, terminal, and runtime services;
- RPC and generated contracts;
- SQL transactions and migrations;
- OpenTelemetry/logging/metrics;
- deterministic tests and test services.

Native UI, React rendering, WebRTC, Tauri, Expo, Tailscale, OpenAI, A2A, and Pi APIs enter through small Effect service adapters. Promise bridges exist only at framework edges.

“Effect-first” does not authorize adding every package before use. Add an official package when a real vertical slice needs it, pin it, and keep one implementation per capability.

## Optional future protocols

- ACP may be evaluated as a provider-session adapter if it materially improves interoperability with non-Pi coding agents.
- OpenTelemetry is the trace context across Maia and A2A.
- No custom Maia A2A extension is created until a demonstrated interoperability gap cannot be represented as a normal A2A Part/Artifact plus Maia receipt reference.

