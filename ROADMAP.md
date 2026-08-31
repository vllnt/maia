# Roadmap

Status: proposed delivery plan. Dates are intentionally omitted until the first executable slice establishes velocity.

## North-star outcome

From outside the home, on a phone connected to the tailnet, the owner can say:

> “Maia, show the fleet. In the MaiaOS Factory, prepare the next CLI milestone with two agents. Read me the plan before starting.”

Maia resolves exact targets, produces a preview, asks for confirmation, starts one durable task graph, streams progress, accepts steering, and returns verifiable receipts. The identical actions are available through CLI, SDK, and API.

## Delivery principles

- CLI first, voice second, apps third.
- One vertical slice at a time across protocol, authority, execution, and evidence.
- One durable task identity; never duplicate uncertain or live work.
- Standards at boundaries: A2A for agents, MCP for tools, Pi SDK for execution.
- Start on one Host22 and one owner; distribute only after the authority model is proven.

## Phase 0 — Greenfield foundation

Deliver:

- private `maiaos/maiaos` Turborepo;
- repository rules and architecture vocabulary;
- CLI, API, voice, and protocol reference targets;
- Node and pnpm pins;
- CI skeleton when the first package exists.

Done when:

- a clean clone installs deterministically;
- `pnpm check` succeeds, even if there are no implementation packages yet;
- documentation clearly marks proposed versus implemented behavior;
- no legacy code or secret is present.

## Phase 1 — CLI kernel and operation contract

First packages: `packages/protocol`, `packages/config`, `apps/cli`.

Deliver:

- `maia version`, `maia doctor`, `maia init`, `maia config validate`;
- operation registry with IDs, schemas, risk classes, scopes, events, and CLI paths;
- Effect services/layers for CLI runtime, terminal, config, filesystem, operations, and deterministic tests;
- generated CLI help and JSON output;
- `.maia` loader with source locations and deterministic resolution;
- local read-only `maia fleet status` fixture.

Done when:

- one operation definition generates CLI parsing, SDK types, and OpenAPI schema;
- human and `--json` output are stable and tested;
- invalid `.maia` files fail with exact paths and no partial writes;
- CLI startup is fast enough for daily use and has deterministic exit codes.
- no ad-hoc Promise retry/event/config subsystem duplicates an available official Effect capability.

## Phase 2 — Durable server and Factory truth

First service: `services/server`; first client package: `packages/sdk`.

Deliver:

- Effect server on loopback with health and capability endpoints;
- SQLite event ledger, projections, migrations, and backup command;
- Factory, Task, Run, Receipt, Node, and Worker schemas;
- operation execute/preview/confirm endpoints;
- idempotency, expected revision, exact target sets, and cursor event replay;
- launchd install/start/status/logs lifecycle from the CLI.

Done when:

- restarting during a command cannot duplicate the task;
- projection rebuild matches the event ledger;
- every accepted/rejected mutation has a receipt;
- stale revision, expired preview, and repeated idempotency key tests pass.

## Phase 3 — Pi SDK worker and first useful Factory

First worker: `services/pi-worker`; first real Factory: `maiaos`.

Deliver:

- out-of-process Pi SDK worker with isolated runtime root;
- official `@mariozechner/pi-*` packages only, wrapped by scoped Effect services and streams;
- task -> assignment -> run -> session -> receipt lineage;
- prompt, steer, follow-up, abort, resume, and event normalization;
- worker lease, heartbeat, drain, quarantine, deadline, and reconciliation;
- MaiaOS Factory files for agents, skills, rules, and acceptance criteria;
- CLI flow: create task, preview, confirm, watch, steer, interrupt, inspect receipt.

Done when:

- one CLI command runs a bounded Pi task against an exact repository and returns evidence;
- killing worker or server produces one reconciled outcome, not a duplicate run;
- no ambient `~/.pi` state is required;
- a denied command or path is demonstrably blocked.

## Phase 4 — A2A v1 piloting and swarm projection

Deliver:

- A2A v1 Agent Card and authenticated endpoint;
- outbound peer catalog and card verification;
- send, stream, get, list, subscribe, and cancel task flows supported by the chosen A2A binding;
- one-to-one mapping between A2A task IDs and Maia task IDs;
- A2A skills for observe fleet, delegate bounded work, watch progress, and publish artifacts;
- Swarm projection over related assignments/runs, with no separate mutable swarm state.

Done when:

- an independent A2A conformance client can discover Maia and complete a task;
- reconnecting a stream preserves event order or returns an explicit gap;
- duplicate external messages do not duplicate Maia tasks;
- an A2A peer cannot bypass Maia policy, preview, or worker leases.

## Phase 5 — Voice before full apps

First voice surface: `maia voice start`, serving a minimal local browser client.

Deliver:

- OpenAI Realtime WebRTC session creation through the Maia server;
- generated voice tools from the operation registry;
- push-to-talk, optional VAD, transcript, barge-in, and immediate interrupt;
- read-only voice flows first: fleet status, Factory status, active runs, blockers;
- mutation flow second: preview, exact spoken summary, confirmation, receipt readback;
- no raw audio retention by default and redacted transcript policy.

Done when:

- voice, CLI, SDK, and API conformance fixtures produce the same normalized operation input and result;
- an ambiguous target cannot mutate state;
- confirmation is bound to preview digest and expires;
- loss of voice provider leaves CLI/API control fully usable.

## Phase 6 — Desktop and Expo mobile

First shared package: `packages/client-core`; apps: `apps/desktop`, then `apps/mobile`.

Deliver:

- connection supervisor, device pairing, token refresh, event resume, and offline cache;
- Tauri desktop client using the shared SDK and browser WebRTC;
- Expo Router mobile client with secure credential storage and a native WebRTC development build;
- Tailscale Serve setup/status/pair flow;
- fleet, Factory, task, run, transcript, preview, confirm, and receipt screens;
- background behavior limited to explicit OS-supported modes.

Done when:

- the phone controls the Host22 from another network through the tailnet;
- desktop, mobile, and CLI show the same revisions and unknown/stale states;
- reconnect does not overwrite newer projections;
- no API key or worker credential exists on a client.

## Phase 7 — Factories, routines, crons, rules, and skills

Deliver:

- versioned Factory manifests and admission policies;
- routine compiler over canonical operations;
- cron scheduler referencing immutable routine revisions;
- agent assignment planner, evaluator role, budgets, concurrency, and capacity policies;
- skill provenance, digest pinning, validation, testing, and controlled updates;
- Factory memory and evidence curation without exposing raw private sessions by default.

Done when:

- a cron trigger and a spoken trigger produce the same operation lineage;
- policy changes are previewed and versioned;
- a Factory can pause admission without killing active work;
- evaluators cannot mutate the work they evaluate unless separately authorized.

## Phase 8 — Hardening and broader fleet

Deliver:

- additional Mac/Linux worker nodes and capacity placement;
- signed releases, update previews, rollback, backup/restore drills;
- audit export, retention controls, budgets, metrics, traces, and incident receipts;
- A2A conformance matrix and hostile-peer tests;
- optional local STT/TTS provider on the Host22;
- explicit multi-user design only if it becomes a real requirement.

Done when:

- a node loss or version skew fails closed and is diagnosable;
- backup restore reproduces authoritative state and receipt verification;
- update and rollback do not duplicate work;
- security and recovery drills have recorded evidence.

## User stories

### Simple — inspect by voice

Flow: “Maia, fleet status” -> `fleet.status` -> current projection -> concise spoken summary plus source revision.

Done when the same fixture returns equivalent data through voice, `maia fleet status --json`, SDK, and API, and stale evidence is spoken as unknown rather than healthy.

### Medium — start and steer exact work

Flow: “Create a task in MaiaOS to implement `factory list`” -> resolve Factory -> preview exact agent, repo, policy, budget, and acceptance criteria -> confirm -> run Pi worker -> speak progress -> steer -> receipt.

Done when retries keep one task/run lineage, steering reaches the exact session, and the receipt links input revision, events, outputs, tests, and final state.

### Complex — pilot a bounded swarm

Flow: “Prepare the next release using planner, implementer, and evaluator agents” -> build dependency graph -> show target files/Factories, capacity, budget, and authority -> confirm -> launch bounded assignments -> surface blockers -> independently evaluate -> settle.

Done when each assignment has one owner and lease, no agent broadens scope, evaluation is independent, partial failure is recoverable, and no command silently targets every Factory.

## Explicitly deferred

- Importing legacy Maia/Harness/Pi Config history.
- Public SaaS or public API exposure.
- A dashboard that duplicates server state or scheduling.
- Unbounded autonomous swarms.
- A custom agent interoperability protocol where A2A fits.
