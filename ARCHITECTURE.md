# Architecture

## Ownership

Maia is the durable control plane and product harness. The official Pi SDK is the foundation for Maia's agent-loop, model, tool, provider, and session primitives.

| Maia harness and control plane own   | Pi SDK provides                        |
| ------------------------------------ | -------------------------------------- |
| projects and workspaces              | model/provider integration             |
| tasks, runs, dispatches, and workers | agent loop and message streaming       |
| durable session and turn identities  | conversation-session mechanics         |
| operation schemas and authorization  | tools, skills, prompts, and extensions |
| event order, receipts, and recovery  | steering, follow-up, and compaction    |
| A2A mapping and external identity    | model-facing context construction      |

The Maia harness worker runs outside `maia-node` and embeds Pi SDK behind a narrow adapter. The node uses only explicit Maia-owned state and does not treat Pi SDK as containment.

## Layers

1. `packages/protocol` is the source of truth for operation identifiers, Effect schemas, errors, events, risk, and receipts.
2. `packages/sdk` provides typed clients for the same registry.
3. `apps/cli` is the first complete client and the reference JSON surface.
4. `services/node` owns durable state, IPC, ordering, leases, and projections.
5. `packages/agent-harness` implements the default Maia harness on official Pi SDK primitives.
6. Desktop, mobile, site, voice, and remote workers remain replaceable clients or capacity.

A business mutation never originates directly in React, Tauri, Expo, a voice prompt, an A2A handler, or a Pi extension. Those surfaces submit a protocol operation to Maia.

## Mutation contract

Consequential operations follow:

1. preview normalized input and exact targets;
2. bind explicit confirmation to actor, operation, input digest, revisions, target set, and expiry;
3. apply with compare-and-set and one idempotency key;
4. reconcile an existing receipt before retrying;
5. emit ordered events and a receipt;
6. prefer hold, drain, disable, archive, or revoke over deletion.

## Agent resources

`maia agent` creates Pi services explicitly:

- auth and model configuration come from `~/.maia/agent`;
- settings are host-owned and loaded only from explicit Maia paths;
- built-in extensions are inline reviewed factories;
- project extension and skill paths come only from `.maia/maia.json`;
- every project path remains below `.maia` and matches its configured digest;
- symbolic links in pinned resources are rejected;
- applicable `AGENTS.md` files are loaded as context only.

Load order is deterministic: Maia built-ins, then configured project resources. Extension loading errors stop startup.

### Agent and swarm boundary

The default Maia harness exposed by `maia agent` is one lean, headless-first, durable work executor. Commands enqueue Maia-owned intent and return receipts promptly; workers are disposable capacity that can stop and resume from durable completed history, stable task/goal state, pending work, and mailbox delivery. Its reviewed built-ins are safety, a session work ledger, one session goal, bounded session processes, and a model-facing adapter for direct parent/child messages. Durable jobs, daemon mutations, and message mailboxes remain Maia control-plane services; the Pi tools do not become independent authorities. TUI, terminal projections, and dashboard polish are deferred until these recovery paths pass.

`maia swarm` is a separate higher-level orchestration surface. It owns session creation and placement, task/run scheduling, retries, leases, and Factory policy. A direct session message coordinates existing relatives; it does not spawn workers, assign authoritative work, or prove completion.

**Maia Providers** is the shared control-plane boundary for every harness, including the default agent and future orchestrator. The node implements a strict, credential-free `provider.pool.list` projection over private `~/.maia/provider-pools/` files plus a node-private, metadata-only durable credential lease authority. The private authority performs deterministic exact-pool selection, fixed-TTL exclusivity, expiry reconciliation, fenced release, and exact safe hydration; active leases are subtracted from the public count. The disabled managed-Pi source candidate binds one exact lease to a session, delivers the bounded credential into worker-private in-memory auth, limits worker lifetime to the lease, and releases after positive process-cleanup proof. Uncertain cleanup preserves exclusivity until expiry reconciliation. No public lease protocol/SDK/CLI operation, renewal, production worker binding, or managed-Pi activation exists. Provider health, live quota observations, renewal, and broader `maia provider` operations remain planned.

The reviewed `vllnt/pi-config` inventory is classified by responsibility rather than copied wholesale:

| Placement | Source capabilities |
| --- | --- |
| `maia agent` built-in | `pi-goal`, `pi-safety`, `pi-tasks`; the session-process portion of `pi-daemon`; a narrow `pi-session-links` adapter |
| `maia swarm` / orchestrator | `pi-crons`, `pi-factory`, `pi-fleet`, `pi-routines`, `pi-rpc`, `pi-subagents`, `pi-workflows` |
| Maia control plane | `pi-a2a`, `pi-codex-pool` as Maia Providers, `pi-config`, durable-daemon authority, `pi-events`, `pi-interactions`, `pi-projects`, `pi-telemetry` |
| Optional digest-pinned agent integration | `pi-custom-compactor`, `pi-exa`, `pi-mcp`, `pi-memory`, `pi-model-policy`, `pi-prompt`, `pi-rlm`, `pi-search`, `pi-vercel-policy` |
| Omit or replace with Pi/client facilities | `pi-cd`, `pi-context`, `pi-cursor`, `pi-prompt-conformance`, `pi-session-chrome`, `pi-session-scratch`, `pi-session-title`, `pi-terminal-ui` |

This is an ownership map, not an implementation claim. Optional integrations remain disabled until a concrete vertical slice reviews their dependencies, authority, state root, and official-Pi compatibility.

## Authority and state

All project-local Maia files are under `<repo>/.maia`; reusable user configuration is under `~/.maia`.

Versioned project intent and digest-pinned resources live directly under `.maia`. Private non-versioned runtime data lives under the ignored `.maia/state/` subtree, while machine-wide runtime data uses the platform Maia state directory. A durable session directory is keyed by the Maia session ID and may contain task/goal state, append-only transcript segments, event/receipt references, and eval projections. Pi JSONL files and disposable Pi session IDs are never authoritative.

Transcripts are valuable observability and eval inputs, but "all data possible" means all policy-permitted structured evidence—not secrets or indiscriminate content capture. Schemas, provenance, redaction, consent, access control, retention, deletion, encryption, and bounded storage apply before telemetry or eval reuse. Raw audio and customer/private content remain excluded by default.

The server owns durable identifiers and revisions. Client caches are projections and cannot overwrite newer server state. Unbounded mutation selectors such as `all` are not valid authority.

## Networking and process boundaries

The node binds to loopback by default. Tailnet reachability does not replace authentication or authorization, and Funnel is not enabled by default.

`@maiaos/agent-harness` builds one official-Pi worker process with a bounded, versioned NDJSON protocol, explicit resource loading, in-memory Pi state, idempotent request handling, and interruption acknowledgment. Node session code targets a neutral managed-Pi service. Production process authority and lifecycle wiring still use a transitional compatibility adapter; imported Codex, installed-harness, and `pi-rpc` implementations are not advertised runtime choices and must be deleted after cutover tests preserve durable state.

## Verification

The minimum repository gate is:

```sh
pnpm check:quality
pnpm test
```

Changed operation contracts also require protocol, CLI, SDK, node, and documentation agreement.
