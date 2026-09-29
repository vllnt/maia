# Maia OS repository

Maia is a primitive-first, extensible AI operating system. Its main product goal is to let people compose trustworthy personalized assistants and focused applications while Maia Node remains the single source of runtime truth.

These rules apply to every change in this repository.

## Scope and evidence

- Use English only in source, documentation, schemas, CLI help, API errors, tests, commit messages, and generated artifacts.
- Treat this repository as a greenfield implementation. Do not copy code from legacy Maia, Harness, or Pi Config repositories unless a task explicitly authorizes a reviewed port with provenance.
- Read the target and its tests before editing. Make the smallest coherent change and avoid unrelated cleanup.
- Distinguish implemented behavior from a proposal. Never claim a runtime, command, API, security property, or test result that was not observed.
- Do not add a dependency, service, hosted product, or protocol extension without explicit approval and a documented reason.

## Delivery order

- Build each vertical slice in this order: protocol registry -> `@maiaos/sdk` -> Maia Node -> CLI-first client -> agent/voice -> desktop/mobile projections.
- CLI, the Expo web renderer, native mobile, and Desktop must reach Maia Node through public `@maiaos/sdk` operations and explicit platform transports; no product client may create a parallel backend or authority path.
- The CLI is the first complete client. UI work must not become a prerequisite for Node or orchestration correctness.
- Keep packages few and cohesive. Extract a package only when at least two real consumers need the boundary.
- Follow the [scope-first source organization contract](./docs/source-organization.md): owned scope folders, export-only indexes and colocated tests. Keep strict ESLint enforcement; migrate legacy violations rather than suppressing them.

## Simplicity and primitive-first extensibility

- Implement the smallest complete vertical slice that solves a demonstrated need. Do not build speculative abstractions, unused configuration, generic frameworks, or compatibility layers without a current consumer.
- Prefer deletion, consolidation, and existing official capabilities over new wrappers, packages, services, or parallel implementations. Keep one authoritative implementation per behavior.
- Extend through the existing primitives and operation registry; add a new extension point only when a concrete feature cannot compose the existing ones. Extensibility does not require dynamic plugins or a framework in advance.
- Keep safety guarantees and supported behavior explicit. Simplify internals, not authentication, confirmation, resource ownership, or verification; avoid qualification work that repeats unchanged evidence without a decision it can change.
- Prefer a small set of composable primitives: versioned rules, Skills, routines/schedules, tasks, messages, reads, previews, trusted confirmations, and receipts.
- Compose primitives through explicit operations instead of adding hidden planning, intent inference, heavyweight workflow engines, or application-specific orchestration frameworks.
- A cross-surface feature declares versioned protocol operations, risk and exposure policy, SDK bindings, Node handlers, and only the CLI, agent, voice, Desktop, or mobile projections it actually needs.
- Maia Node alone registers capabilities and owns validation, authorization, durable state, execution, event order, projections, and receipts. Extensions may contribute bounded capabilities but cannot become another authority.
- Establish static registries and mechanical parity checks during foundation work. Defer runtime extension loading until provenance, compatibility, capability scoping, confirmation, isolation, rollback, and audit contracts exist; never grant ambient shell, filesystem, process, network, or credential authority.

## Effect everywhere in TypeScript

- Effect is mandatory for all TypeScript application and runtime behavior in this repository, including CLI, server, Pi worker, SDK, configuration, connection supervision, voice orchestration, app business logic, and tests. Pure data transformations and framework rendering may remain plain TypeScript.
- Do not introduce application-owned `Promise` or `async` orchestration, event emitters, retry loops, config loaders, HTTP/RPC layers, schema validators, SQL wrappers, loggers, metrics, test clocks, or lifecycle state machines when an official Effect capability applies.
- Model every side-effecting capability as an Effect service with explicit `Layer`, `Scope`, typed errors, interruption, and resource ownership. Dependencies must be provided through layers rather than imported ambient singletons.
- Wrap native and framework APIs such as React, Tauri, Expo, WebRTC, OpenAI, A2A, Tailscale, and Pi at the smallest boundary, then lift them into Effect immediately. Raw `Promise` values may exist only inside those boundary adapters and must not cross into application logic.
- React components own rendering only. Hooks and event handlers must delegate side effects and business decisions to Effect programs and services rather than implement parallel imperative workflows.
- Tests for Effect-owned behavior must use deterministic Effect services, layers, clocks, and scoped resources; do not replace them with ad hoc Promise mocks or global state.
- Use one official Effect implementation per capability. Do not add unused Effect packages before a real vertical slice needs them.

## One operation contract

- `packages/protocol` is the sole source of truth for operation IDs, schemas, risk class, authorization scope, errors, events, receipts, and surface-exposure metadata.
- SDK methods, CLI commands, Node handlers, HTTP routes, Realtime voice tools, agent tools, and app actions must be generated from or mechanically checked against that registry.
- `@maiaos/sdk` is the sole product-client request boundary; it transports typed operations but never owns business authority.
- Do not implement business operations directly in a voice prompt, React component, Tauri command, Expo module, mobile adapter, or A2A handler.
- A new operation is incomplete until its protocol, SDK method, Node handler, applicable CLI/agent/voice/client exposure, receipt policy, and contract tests agree.

## Authority and state

- Maia Node owns runtime identity, prompts and tool projections, durable tasks, runs, sessions, leases, receipts, event order, and authoritative projections.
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
- Pi SDK runs out of process behind a narrow Effect adapter. Production dependencies must use official `@earendil-works/pi-*` packages; do not use a forked Pi package. Do not depend on ambient `~/.pi` state or assume Pi provides a sandbox.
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
- [agent](./packages/agent/README.md), [client core](./packages/client-core/README.md), [protocol](./packages/protocol/README.md), [SDK](./packages/sdk/README.md), and [telemetry](./packages/telemetry/README.md)
- [node service](./services/node/README.md)
