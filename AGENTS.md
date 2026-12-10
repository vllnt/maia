# Maia OS repository

Maia is a primitive-first AI operating system. Maia Node is the single source
of runtime truth; clients, agents and harnesses are replaceable projections or
capacity. These rules apply to every change in this repository.

**Primary goal:** give people and agents every primitive they need to work
together at full speed. Maia runs the work, routes every message, traces
every action and enforces every policy, so people set the intent and the
rules and agents carry them out. Judge every change by whether it makes that
collaboration faster, more reliable or easier to trust.

## Documentation map

Read the smallest document that owns your change.

- [Decision log](https://maia-os.vllnt.com/en/docs/decisions): why something was chosen.
- [Documentation index](https://maia-os.vllnt.com/en/docs): every document.
- [Target architecture](./docs/contributing/architecture.mdx): where every change moves.
- [Architecture](https://maia-os.vllnt.com/en/docs/architecture): ownership, layers, `.maia` scopes.
- [Contracts](https://maia-os.vllnt.com/en/docs/reference/contracts): operation IDs, schemas, events,
  receipts. [CLI reference](https://maia-os.vllnt.com/en/docs/reference/cli): CLI grammar, model
  tools, JSON output.
- [Node](https://maia-os.vllnt.com/en/docs/maia-node/architecture): Sessions, identity, workers,
  observation. [Harness configuration](https://maia-os.vllnt.com/en/docs/maia-node/harness-configuration)
  and [telemetry](https://maia-os.vllnt.com/en/docs/maia-node/telemetry).
- [Agent](https://maia-os.vllnt.com/en/docs/maia-agent/architecture): Pi kernel, context, Skill
  loading. [Skills](https://maia-os.vllnt.com/en/docs/skills): standard operating procedures, their
  pins, updates and tools.
- [Swarm](https://maia-os.vllnt.com/en/docs/maia-swarm/architecture): coordinators, delegation,
  placement, A2A. [Coordination primitives](https://maia-os.vllnt.com/en/docs/maia-swarm/coordination)
  and [vendor executors](https://maia-os.vllnt.com/en/docs/maia-swarm/external-executors).
- [Providers](https://maia-os.vllnt.com/en/docs/providers/architecture): accounts, login, model
  providers.
- [Clients](https://maia-os.vllnt.com/en/docs/clients/architecture): Desktop and mobile.
- [Operations](https://maia-os.vllnt.com/en/docs/operations): deployment, identity, backup,
  observability. [Team Workspaces and control Nodes](https://maia-os.vllnt.com/en/docs/team-workspaces-and-control-nodes).
- [Release](https://maia-os.vllnt.com/en/docs/release): channels, updates, compatibility.
- [Development](./docs/contributing/development.mdx): setup, worktrees, local gates.
  [Benchmarks](./docs/contributing/benchmarks.mdx): metrics, comparisons, regression policy.
- [Source organization](./docs/contributing/source-organization.mdx): folder, export and
  test layout.
- [Security](./SECURITY.md): reporting and security guarantees.

## Component map

Read the component README, and its `AGENTS.md` rules where present, before
changing its scope:

- [CLI](./apps/cli/README.md), [client](./apps/client/README.md), [desktop](./apps/desktop/README.md), [panel](./apps/panel/README.md) and [web](./apps/web/README.md)
- [agent](./packages/agent/README.md), [client core](./packages/client-core/README.md), [protocol](./packages/protocol/README.md), [SDK](./packages/sdk/README.md), and [web UI](./packages/web-ui/README.md)
- [node service](./services/node/README.md)

Component rules: [CLI](./apps/cli/AGENTS.md), [client](./apps/client/AGENTS.md),
[desktop](./apps/desktop/AGENTS.md), [web](./apps/web/AGENTS.md),
[protocol](./packages/protocol/AGENTS.md), [SDK](./packages/sdk/AGENTS.md) and
[Node](./services/node/AGENTS.md).

## Scope and evidence

- Use English only in source, documentation, schemas, CLI help, API errors,
  tests, commit messages and generated artifacts.
- This is a greenfield implementation. Do not copy code from another
  repository unless a task explicitly authorizes a reviewed port with
  provenance.
- Read the target and its tests before editing. Make the smallest coherent
  change; avoid unrelated cleanup.
- Distinguish implemented behavior from a proposal. Never claim a runtime,
  command, API, security property or test result that was not observed. Status
  labels: **Implemented** (shipped through the public surface and release
  gates), **Source candidate** (source-implemented candidate: code exists,
  qualification pending),
  **Planned**, **Unsupported**, **Deprecated**.
- Do not add a dependency, service, hosted product or protocol extension
  without explicit approval and a documented reason.

## Supervisor protocol

A supervisor may answer an agent's questions in place of a person at the
terminal, within the authority its role already holds
([D-180](https://maia-os.vllnt.com/en/docs/decisions#d-180)); this protocol grants none. Every question
an agent asks follows the same protocol:

- Ask through the harness's question tool, never as prose, and only for a
  decision the request, the code and sensible defaults cannot settle: missing
  authority or a consequential scope or behavior choice.
- Offer 2 to 4 concrete options. Put the recommended option first and make it
  the reversible one; say what each option changes.
- Keep independent work running while a question waits.
- If a question is unanswered after 15 minutes, proceed with the recommended
  option and say so in the next status report, but only when that option is
  reversible and needs no authority or confirmation the agent lacks. A
  question about missing authority, a required confirmation or an action that
  cannot be undone waits for the answer.
- Record a decision that outlives the task under `### Decision` in the pull
  request body; a maintainer assigns the D-number at merge in the
  [decision log](https://maia-os.vllnt.com/en/docs/decisions) on the site.

## Delivery order

- Build each vertical slice in this order: protocol registry -> `@maiaos/sdk`
  -> Maia Node -> CLI -> agent/voice -> Desktop/mobile projections.
- CLI, the Expo renderer, native mobile and Desktop reach Maia Node only
  through public `@maiaos/sdk` operations and explicit platform transports.
  No product client creates a parallel backend or authority path.
- One product UI (D-381): `apps/web` is the UI of every client. Desktop and
  mobile are native shells that host it over `@maiaos/sdk/shell`; host chrome
  and native capabilities may differ, pages, layout and interaction do not
  fork by platform, and `apps/client` is the iOS shell, with no UI file of
  its own.
- The CLI is the first complete client. UI work is never a prerequisite for
  Node or orchestration correctness.
- Keep packages few and cohesive. Extract a package only when at least two real
  consumers need the boundary.
- Follow the [source organization contract](./docs/contributing/source-organization.mdx):
  the [`maia-source` ESLint rules](./scripts/eslint/source-organization/index.mjs)
  name each fix; legacy violations only shrink in the baseline, never suppressed.

## Simplicity and extensibility

- Build the smallest complete vertical slice for a demonstrated need. No
  speculative abstractions, unused configuration, generic frameworks or
  compatibility layers without a current consumer.
- Prefer deletion, consolidation and existing official capabilities over new
  wrappers, packages, services or parallel implementations. Keep one
  authoritative implementation per behavior.
- Compose a small set of primitives through explicit operations: versioned
  rules, Skills, routines/schedules, tasks, messages, reads, previews, trusted
  confirmations and receipts. Add an extension point only when a concrete
  feature cannot compose them; extensibility does not require dynamic plugins
  or a framework in advance. No hidden planning, intent inference, heavyweight
  workflow engines or application-specific orchestration frameworks.
- Keep safety guarantees and supported behavior explicit. Simplify internals,
  never authentication, confirmation, resource ownership or verification.
  Skip qualification work that repeats unchanged evidence without a decision
  it can change.
- Static registries and mechanical parity checks come first. Defer runtime
  extension loading until provenance, compatibility, capability scoping,
  confirmation, isolation, rollback and audit contracts exist. Extensions may
  contribute bounded capabilities but never become another authority. Never
  grant ambient shell, filesystem, process, network or credential authority.

## Effect everywhere, no exception

- Effect is mandatory for all TypeScript application and runtime behavior: CLI,
  Node, Pi worker, SDK, configuration, connection supervision, voice
  orchestration, app business logic and tests. Pure data transformations and
  framework rendering may stay plain TypeScript.
- Where an official Effect capability applies, do not write application-owned
  `Promise`/`async` orchestration, event emitters, retry loops, config loaders,
  HTTP/RPC layers, schema validators, SQL wrappers, loggers, metrics, test
  clocks or lifecycle state machines.
- Model every side-effecting capability as an Effect service with an explicit
  `Layer`, `Scope`, typed errors, interruption and resource ownership. Provide
  dependencies through layers, never imported ambient singletons.
- Wrap native and framework APIs (React, Tauri, Expo, WebRTC, OpenAI, A2A,
  Tailscale, Pi) at the smallest boundary and lift them into Effect at once.
  Raw `Promise` values stay inside those adapters.
- React components only render. Hooks and event handlers delegate side effects
  and business decisions to Effect programs and services.
- Tests of Effect-owned behavior use deterministic Effect services, layers,
  clocks and scoped resources, never ad hoc Promise mocks or global state.
- Use one official Effect implementation per capability. Do not add an Effect
  package before a real vertical slice needs it.
- The [`maia-effect` rules](./docs/contributing/effect.mdx) enforce this in every workspace
  `src/` and name each replacement; adapters are allow-listed, and legacy gaps
  only shrink in the baseline.
- One language ([architecture](./docs/contributing/architecture.mdx#one-language)):
  everything Maia ships is TypeScript on Effect, compiled to native by
  scriptc; Node 24 stays the reference runtime and the fallback. Only a thin
  C shim (PTYs, passing connections between processes, OS sandbox calls) is
  native code; Desktop's Tauri crate is the named exception. No process is
  exempt from Effect, the host and model-proxy included. This replaces
  D-182's plan for new Rust work.

## One operation contract

- `packages/protocol` is the only source of truth for operation IDs, schemas,
  risk class, authorization scope, errors, events, receipts and surface
  exposure.
- SDK methods, CLI commands, Node handlers, HTTP routes, Realtime voice tools,
  agent tools and app actions are generated from that registry or mechanically
  checked against it.
- `@maiaos/sdk` is the only product-client request boundary. It transports
  typed operations and never owns business authority. There is no Maia
  terminal multiplexer (D-175 and D-177 are replaced); the CLI attaches to
  one terminal.
- Never implement a business operation directly in a voice prompt, React
  component, Tauri command, Expo module, mobile adapter or A2A handler.
- An operation is incomplete until its protocol entry with risk and exposure
  policy, SDK method, Node handler, receipt policy, contract tests and the CLI,
  agent, voice, Desktop or mobile projections it actually needs agree.

## Authority and state

- Maia Node alone registers capabilities and owns validation, authorization,
  durable state, runtime identity, prompts and tool projections, durable tasks,
  runs, Sessions, leases, execution, receipts, event order and authoritative
  projections.
- Clients are replaceable projections. Cached client state never overwrites
  newer server state or invents health, permissions or lifecycle state.
- Versioned intent belongs in `.maia`; runtime state and secrets do not.
- Use exact identifiers (Workspace, Project, task, run, Session, worker,
  revision). Never introduce an unbounded mutation target such as `all`.

## Architecture rules

- A Node runs one machine's Sessions; a Server is an organization's shared
  place, runs no Sessions and never reaches into a Node.
- Six nouns: Operation, Resource, Principal, Grant, Journal entry, Ask.
- Minimal core: no Session sandbox by default, only confirmation tiers on;
  other controls are opt-in, layered user ⊂ Project ⊂ Workspace ⊂ Server
  with organization floors. Third-party plugin code always runs sandboxed.
- Every change follows the
  [removal checklist](./docs/contributing/architecture.mdx#removal-checklist)
  and passes `pnpm check:architecture`.

## Mutations

- Consequential mutations follow preview -> explicit confirmation ->
  compare-and-set and idempotency -> receipt.
- Bind a confirmation to the exact operation, normalized input digest, actor,
  revision, expiry and target set.
- Retries reuse the same idempotency key and reconcile prior receipts before
  creating new work.
- Prefer reversible states (hold, drain, disable, archive, revoke) over
  deletion.
- Voice may propose an operation but never bypasses the validation and
  confirmation the CLI and API require.

## Agents and protocols

- A2A v1 is the external agent boundary for discovery, messages, tasks,
  artifacts and task updates. A2A peers never receive internal worker leases
  or mutation authority. Each accepted A2A task maps to one durable Maia task,
  and both identities are preserved.
- MCP supplies tools and context. It never owns Workspace, Project or task
  truth.
- Pi runs out of process behind an Effect adapter. Use only official
  `@earendil-works/pi-*` packages, never a fork. Never depend on ambient `~/.pi`
  state or treat Pi as a sandbox.
- Agent definitions, prompts, rules, Skills and routines are versioned inputs.
  Running workers are disposable capacity.

## Security and networking

- Bind the Node to loopback by default. A person can confirm one explicit,
  authenticated private-network listener
  ([D-230](https://maia-os.vllnt.com/en/docs/decisions#d-230)):
  a private IPv4 address and an explicit port, off until confirmed, serving the
  operator's bearer alone. Never bind a wildcard or public address, or expose
  the Node through a public tunnel by default.
- Maia needs no overlay network: Nodes, mobile and federation use HTTPS/WSS
  or loopback with Maia's own pairing, bearer and identity authentication; a
  tailnet, VPN, LAN or reverse proxy is the user's choice. Reachability never
  replaces Maia authentication or authorization.
- Never commit secrets, tokens, raw voice recordings, personal transcripts,
  runtime databases or generated credentials.
- Voice keeps no raw audio by default; transcript persistence is opt-in.
- Fail closed when identity, policy, revision, ownership or evidence is
  incomplete.

## Public repository

This repository is public and its history is permanent. Every commit, branch
and tag name, pull request title and body, review comment, issue and CI log is
published the moment it is pushed or posted; a later commit does not remove
it.

- Never publish secrets, tokens, keys, credentials or session cookies, even
  expired or test ones. Fixtures build credential-shaped values from plainly
  fake parts.
- Never publish personal or private data: personal names other than public
  GitHub handles, personal email addresses, phone numbers, private hostnames
  or machine names, internal IP addresses, private network names, local home
  paths, private repository, product or customer names, and links to private
  chats, tickets or documents.
- Use placeholders instead: `example.com`, `user@example.com`, the
  documentation address ranges `192.0.2.0/24`, `198.51.100.0/24` and
  `203.0.113.0/24`, `<host>` and `$HOME`.
- Commit as your GitHub noreply address. A `Co-authored-by` or
  `Signed-off-by` trailer names a noreply or bot address only: a squash merge
  copies author addresses into the published commit.
- Logs, transcripts, screenshots, benchmark output and generated files carry
  the same data. Redact them before you commit them or paste them into a pull
  request, issue or comment.
- Keep private notes, run logs and agent state outside tracked files, and
  stage files by name rather than with `git add -A` or `git add .`.
- The guards: the pre-commit hook blocks credential formats in staged lines
  and, with the pinned secret scanner installed, runs the secret scan; the
  pre-push hook refuses unsigned commits and scans for private terms when
  `MAIA_GEN_DENYLIST_FILE` names the term list (without it, a note only).
  CI repeats both scans and fails closed, GitHub push protection refuses
  known secret formats, and `pnpm public:check` scans the whole history.
  The local hooks are a first line, not the gate. Never bypass or weaken a
  guard to land a change; rewrite the change instead.
- If something private is published, report it privately as the
  [security policy](./SECURITY.md) describes, and revoke a leaked secret at
  once. A force-push does not undo a leak: `main` refuses one, and copies
  already fetched keep it.

## Quality

- Add tests at the lowest useful boundary and a contract test for every
  operation, following the [testing policy](./docs/contributing/testing.mdx).
- Use deterministic clocks, IDs, transports and worker layers in tests.
- Before handoff, run the lint, typecheck and tests of the packages you
  changed and `pnpm check:changed --quick`, the checks the pre-push hook runs.
  CI runs every check the change can affect (format, types, tests, generated
  contracts, documentation) and is the gate a change must pass to merge; never
  skip a hook to reach it.
  `pnpm check:changed` runs the affected checks locally and `pnpm check`
  everything (see [development](./docs/contributing/development.mdx)).
  A change's net source growth stays within the
  [growth budget](./docs/contributing/development.mdx#growth-budget) or its commit says why.
- Run the web app's dev server with `pnpm --silent dev:web start --json` and end it with
  `pnpm dev:web stop`, never a bare `next dev`.
- Work in parallel through `pnpm dev:worktree create <name>`: each worktree
  gets its own branch, Maia profile, `MAIA_HOME` and port block.
  `pnpm dev:clean` removes the ones whose work landed.
- Public documentation is authored as MDX in [`docs/`](./docs/index.mdx) and
  imported by the docs site per release tag; `CHANGELOG.md` sits at the root
  (D-242). The [contract](./scripts/quality/documentation-contract.mjs) names
  the layout. When vocabulary, commands, schemas or protocol support change,
  update the page in `docs/` in the same pull request, and put a decision under
  `### Decision` in the pull request body. A slice's status lives in its pull
  request; planning material stays outside this repository.
