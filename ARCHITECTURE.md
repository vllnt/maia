# Architecture

Status: proposed v1 architecture. The repository currently contains no runtime implementation.

## North star

MaiaOS is one local-first control plane that lets one owner pilot a fleet of product Factories from the CLI and realtime voice, then from desktop and mobile. The Host22 is the initial authoritative node. Other nodes and external agents join through explicit capabilities and standard protocols.

```text
CLI       Voice Web       Tauri       Expo
 |            |             |           |
 +------------+-------------+-----------+
              typed Maia SDK
                    |
        HTTP operations + event stream
                    |
        authoritative Effect server
          /        |        |       \
   config/git   SQLite   A2A v1   Pi workers
    (.maia)     + events   peers    (processes)
                    |
              Tailscale Serve
             tailnet-only HTTPS
```

## Isomorphic operation model

Every control action is declared once as an `OperationSpec`.

```ts
interface OperationSpec<Input, Output> {
  id: string;                    // e.g. "task.create"
  kind: "query" | "session" | "command";
  risk: "read" | "low" | "consequential" | "destructive";
  scope: string;                 // authorization scope
  input: Schema<Input>;
  output: Schema<Output>;
  preview?: Schema<Preview>;
  events: readonly string[];
  cli: readonly string[];        // ["task", "create"]
  voice: "enabled" | "read-only" | "disabled";
}
```

The registry generates or verifies:

- CLI parser and help.
- Typed SDK methods.
- OpenAPI operation schemas.
- Realtime function tools and safe spoken summaries.
- Authorization mapping.
- Preview/confirmation requirements.
- Contract fixtures and receipts.

Literal transport syntax may differ, but semantics cannot. Bootstrap commands that must work while the server is down are the only CLI-only exception.

## Authority boundaries

### Server

The server is the sole mutation authority. It owns:

- durable Factory tasks and dependency graphs;
- run, attempt, Pi session, and worker-lease identity;
- serialized command admission and idempotency;
- policy evaluation and preview digests;
- append-only events, projections, and receipts;
- pairing, device authorization, and peer trust.

### Clients

CLI, voice, desktop, and mobile select and render operations. They may cache projections for offline inspection, but they cannot manufacture lifecycle or authorization state. `unknown` is a valid status when the server lacks fresh evidence.

### `.maia`

Git owns versioned desired intent:

```text
.maia/
  maia.yaml
  rules/
  factories/<factory-id>/
    factory.yaml
    agents/<agent-id>.md
    skills/<skill-id>/SKILL.md
    routines/<routine-id>.yaml
    crons/<cron-id>.yaml
```

Cron files reference a routine revision and trigger policy; they do not contain runtime scheduler state. Runtime state stays in the server database.

## Initial monorepo boundaries

| Path | Responsibility |
| --- | --- |
| `apps/cli` | Primary human interface and local bootstrap commands. |
| `services/server` | Effect HTTP/RPC server, command engine, projections, auth, scheduler. |
| `services/pi-worker` | Child-process Pi SDK adapter, session event normalization, cancellation. |
| `packages/protocol` | Schemas, operation registry, events, errors, IDs, conformance fixtures. |
| `packages/sdk` | Typed transport-neutral client generated from protocol. |
| `packages/client-core` | Connection supervisor, auth, cache, event resume; no visual code. |
| `packages/config` | `.maia` parser, resolver, migrations, validation. |
| `apps/desktop` | Tauri shell and desktop renderer, added after voice CLI/web slice. |
| `apps/mobile` | Expo Router client and native audio adapter, added last among clients. |

Do not create all packages on day one. Each appears with its first tested vertical slice.

## Server design

- Effect-first TypeScript platform everywhere, not only on the server. Use official Effect packages by default for Effect/Layer/Scope, Schema, Config, Platform HTTP/filesystem/command/terminal, RPC, SQL, Stream, Schedule, telemetry, redaction, and tests.
- React/Tauri/Expo/WebRTC/A2A/OpenAI/Pi code is a thin adapter into Effect services. Components do not own retries, subscriptions, command state, or business mutations.
- Add Effect packages incrementally with real slices and pinned versions; maximize use of official capabilities, not the dependency count.
- SQLite in WAL mode for the single Host22 authority; a transactional event ledger and projections share one commit boundary.
- Content-addressed artifact files outside Git; database records store hashes and metadata.
- One serialized command admission queue per authority scope, with bounded asynchronous workers after commit.
- Cursor-based event replay. A gap is explicit; clients resnapshot instead of guessing.
- Launchd supervises the server. It binds `127.0.0.1:4111`; Tailscale Serve terminates tailnet HTTPS.

## Domain model

| Entity | Meaning |
| --- | --- |
| Fleet | Projection of all registered nodes and Factories. |
| Node | Machine identity, health evidence, capacity, and supported worker profiles. |
| Factory | Durable product authority with backlog and versioned configuration. |
| Agent | Versioned role, instructions, model policy, tools, and capabilities. |
| Assignment | Exact binding of an Agent revision to a Task and worker profile. |
| Swarm | Projection of related active assignments/runs; never a second task store. |
| Task | Durable desired outcome with dependencies and acceptance criteria. |
| Run | One admitted execution of a Task. |
| Session | Provider/Pi conversation state associated with a Run. |
| Worker | Disposable process holding a bounded lease. |
| Routine | Versioned sequence of canonical operations. |
| Cron | Trigger referencing an immutable Routine revision. |
| Rule | Versioned admission, authority, budget, or effect policy. |
| Skill | Versioned instruction bundle with provenance and digest. |
| Receipt | Immutable evidence for one accepted or rejected command. |

## Pi SDK harness

Pi is an execution engine, not Maia's control plane. Production code uses only official `@mariozechner/pi-coding-agent`, `@mariozechner/pi-agent-core`, and `@mariozechner/pi-ai` APIs as needed; no forked Pi package.

- Each worker is an out-of-process child with an explicit runtime root, cwd, model policy, allowed tools, deadline, and lease.
- The adapter uses Pi SDK session creation, events, prompt, steer/follow-up, abort, and session persistence behind a Maia interface.
- Pi events are normalized into Maia events before persistence.
- No ambient `~/.pi` config, sessions, extensions, prompts, or credentials are inherited by default.
- Because Pi does not provide an OS sandbox, Maia must enforce process, filesystem, command, network, and secret boundaries separately.

## Open protocols

- **A2A v1.0:** external agent discovery, messages, tasks, artifacts, streaming updates, and cancellation.
- **MCP:** tools and contextual resources exposed to an agent.
- **Pi SDK:** local managed execution adapter.
- **Maia operations:** owner-facing control, policy, leases, revisions, confirmations, and receipts.

A2A is not used as the internal event store. An accepted inbound A2A task maps one-to-one to a durable Maia task, preserving external `taskId`/`contextId` and internal IDs.

## Network and identity

1. The server listens on loopback only.
2. `tailscale serve --bg --https=443 http://127.0.0.1:4111` exposes it privately.
3. Tailnet ACLs restrict which devices may connect.
4. Maia device pairing creates a one-time token and device key.
5. Short-lived Maia access tokens authorize each operation; holding a tailnet address is not sufficient.
6. Mutations additionally require expected revision, idempotency key, and confirmation when classified consequential.

## Voice transaction

```text
speech -> transcript/intent -> canonical OperationSpec
       -> validate and authorize -> preview
       -> spoken + visual exact summary
       -> explicit confirmation bound to digest and expiry
       -> CAS/idempotent apply -> receipt -> spoken result
```

The voice model never receives database credentials, Pi worker authority, or a generic shell tool. It only receives generated operation tools allowed for the current actor and session.

## Initial non-goals

- Migrating legacy repositories or preserving their internal APIs.
- Public internet exposure or Tailscale Funnel.
- Multi-user tenancy in the first release.
- A decorative dashboard before CLI and voice control work end-to-end.
- Running every task in parallel or providing a mutation target named `all`.
- Storing raw voice audio by default.
- Inventing a proprietary replacement for A2A or MCP.
