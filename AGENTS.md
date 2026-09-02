# Repository rules

These rules apply to every change in this repository.

## Scope and evidence

- Use English only in source, documentation, schemas, CLI help, API errors, tests, commit messages, and generated artifacts.
- Treat this repository as a greenfield implementation. Do not copy code from legacy Maia, Harness, or Pi Config repositories unless a task explicitly authorizes a reviewed port with provenance.
- Read the target and its tests before editing. Make the smallest coherent change and avoid unrelated cleanup.
- Distinguish implemented behavior from a proposal. Never claim a runtime, command, API, security property, or test result that was not observed.
- Do not add a dependency, service, hosted product, or protocol extension without explicit approval and a documented reason.

## Delivery order

- Build vertical slices in this order: protocol -> CLI -> server -> Pi worker -> voice -> desktop/mobile.
- The CLI is the first complete client. UI work must not become a prerequisite for server or orchestration correctness.
- Keep packages few and cohesive. Extract a package only when at least two real consumers need the boundary.

## Effect everywhere in TypeScript

- Effect is mandatory for all TypeScript application and runtime behavior in this repository, including CLI, server, Pi worker, SDK, configuration, connection supervision, voice orchestration, app business logic, and tests. Pure data transformations and framework rendering may remain plain TypeScript.
- Do not introduce application-owned `Promise` or `async` orchestration, event emitters, retry loops, config loaders, HTTP/RPC layers, schema validators, SQL wrappers, loggers, metrics, test clocks, or lifecycle state machines when an official Effect capability applies.
- Model every side-effecting capability as an Effect service with explicit `Layer`, `Scope`, typed errors, interruption, and resource ownership. Dependencies must be provided through layers rather than imported ambient singletons.
- Wrap native and framework APIs such as React, Tauri, Expo, WebRTC, OpenAI, A2A, Tailscale, and Pi at the smallest boundary, then lift them into Effect immediately. Raw `Promise` values may exist only inside those boundary adapters and must not cross into application logic.
- React components own rendering only. Hooks and event handlers must delegate side effects and business decisions to Effect programs and services rather than implement parallel imperative workflows.
- Tests for Effect-owned behavior must use deterministic Effect services, layers, clocks, and scoped resources; do not replace them with ad hoc Promise mocks or global state.
- Use one official Effect implementation per capability. Do not add unused Effect packages before a real vertical slice needs them.

## One operation contract

- `packages/protocol` is the sole source of truth for operation IDs, schemas, risk class, authorization scope, errors, events, and receipts.
- CLI commands, SDK methods, HTTP routes, Realtime voice tools, and app actions must be generated from or mechanically checked against that registry.
- Do not implement business mutations directly in a voice prompt, React component, Tauri command, Expo module, or A2A handler.
- A new operation is incomplete until CLI, API schema, voice exposure policy, receipt, and contract tests agree.

## Authority and state

- The Maia server owns durable tasks, runs, sessions, leases, receipts, event order, and projections.
- Clients are replaceable projections. Cached client state must never overwrite newer server state or invent health, permissions, or lifecycle state.
- Versioned intent belongs in `.maia`; runtime state and secrets do not.
- Use exact Factory, task, run, session, worker, and revision identifiers. Do not introduce an unbounded mutation target such as `all`.

## Mutations

- Consequential mutations follow preview -> explicit confirmation -> compare-and-set/idempotency -> receipt.
- Bind confirmation to the exact operation, normalized input digest, actor, revision, expiry, and target set.
- Retries must reuse the same idempotency key and reconcile prior receipts before creating new work.
- Prefer reversible states such as hold, drain, disable, archive, or revoke over deletion.
- Voice may propose an operation but must never bypass the same validation and confirmation required by CLI/API.

## Agents and protocols

- A2A v1 is the external agent interoperability boundary for discovery, messages, tasks, artifacts, and task updates.
- A2A peers do not receive internal worker leases or mutation authority. Map every accepted A2A task to one durable Maia task and preserve both identities.
- MCP is for tools and context, not Factory ownership or task truth.
- Pi SDK runs out of process behind a narrow Effect adapter. Production dependencies must use official `@mariozechner/pi-*` packages from `badlogic/pi-mono`; do not use a forked Pi package. Do not depend on ambient `~/.pi` state or assume Pi provides a sandbox.
- Agent definitions, prompts, rules, skills, and routines are versioned inputs. Running workers are disposable capacity.

## Security and networking

- Bind the server to loopback by default. Tailnet reachability does not replace Maia authentication or authorization.
- Never expose the server through Tailscale Funnel by default.
- Never commit secrets, tokens, raw voice recordings, personal transcripts, runtime databases, or generated credentials.
- Default voice retention is no raw audio and opt-in transcript persistence.
- Fail closed when identity, policy, revision, ownership, or evidence is incomplete.

## Quality

- Add tests at the lowest useful boundary and a contract test for every operation.
- Use deterministic clocks, IDs, transports, and worker layers in tests.
- Verify formatting, types, tests, generated contracts, and documentation before handoff.
- Keep docs current when changing vocabulary, commands, schemas, protocol support, or roadmap status.

## Component map

Read the component README before changing its scope:

- [CLI](./apps/cli/README.md), [client](./apps/client/README.md), [desktop](./apps/desktop/README.md), and [site](./apps/site/README.md)
- [agent harness](./packages/agent-harness/README.md), [client core](./packages/client-core/README.md), [local IPC](./packages/local-ipc/README.md), [platform services](./packages/platform-services/README.md), [protocol](./packages/protocol/README.md), [SDK](./packages/sdk/README.md), and [telemetry](./packages/telemetry/README.md)
- [node service](./services/node/README.md)
