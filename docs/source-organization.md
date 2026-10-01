# Scope-first source organization

Status: approved plan for R0a
([decision](./decisions.md#d-059)); the
[roadmap](../ROADMAP.md#r0a--scope-first-organization-and-architecture-remediation)
owns the delivery order. Implemented: every package was moved into owned scopes
on 2026-09-29, and the `maia-source/layout` ESLint rule enforces the folder,
index and test contract below at error severity. Planned: the open SO1a tooling
gaps, the finer SO6 splits, and the behavior work in SO3–SO5 and SO7.

[Repository rules](../AGENTS.md) keep the authority, Effect, dependency and
verification requirements. Component READMEs own current implementation status.
Do not copy these rules into every folder.

## Scopes

A **scope** is one named responsibility, such as interaction, terminal control,
observation or connection discovery. It is not a folder for all types, all
services or all components of unrelated features.

- Keep the existing packages. Add a package only for a shared boundary with at
  least two real consumers.
- Put implementation, private models, policies, fixtures and tests beside their
  owner. Split a large scope by lifecycle, trust or behavior, not by file count.
- Do not create empty scopes, one folder per function, forwarding chains without
  consumers, or mandatory service/controller/repository layers.
- Name files by responsibility: `interaction-recovery.ts`, not `helpers.ts`. A
  scoped `policy.ts` may hold that scope's limits; a repository-wide constants
  barrel may not.
- A move preserves public imports, operation IDs, wire meanings, database
  identities, receipts, confirmations and resource lifetimes. Simplify
  duplicated lifecycle and metadata handling, never authentication, revision
  checks, containment, cleanup, bounds or verification.

A scope grows by real responsibilities, not a template:

```text
interaction/
├── index.ts                    # export-only public entry
├── interaction-service.ts
├── interaction-service.test.ts
├── interaction-recovery.ts
├── interaction-recovery.test.ts
└── testing/
    └── interaction-fixture.ts  # scoped fixture, not a test bucket
```

A private type stays with its implementation until a second real module needs
it. A folder that only contains child scopes needs no index.

## Export-only indexes

An index re-exports explicit names from its owner and implements nothing:

```ts
export { makeInteractionClient } from "./interaction-client.js";
export type { InteractionClient } from "./interaction-client.js";
```

- No declarations, imports, initialization, default expressions, schema
  construction, layer or registry assembly, or request handlers in `index.ts`.
- No wildcard exports: every exported name is a public commitment.
- Client assembly goes in a named module (for example `local-node-client.ts`),
  registry assembly in the registry's owning module, and executable startup in
  `bin/` or a named composition module.
- A source root may expose the package through `src/index.ts`, tested by
  `src/index.test.ts`. Everything else lives in scopes.
- Use the package's module-resolution convention, including `.js` specifiers
  for compiled Node ESM.

## Import direction

- Within a scope, import the implementation file directly, never the scope's
  own index.
- Across scopes, import the owning public entry. A parent composition module may
  assemble child entries; children do not import the parent index.
- Across packages, use declared package exports, never another package's `src/`
  or `dist/` path. The internal tree implies no new package subpaths.
- Node-only transport and discovery stay under the explicit `@maiaos/sdk/node`
  subpath, never re-exported from the SDK root or a shared UI index.
- Keep dependencies acyclic. An export-only barrel can still create a cycle or
  pull a native dependency into a browser bundle.
- Tests may use private files of their own scope; boundary tests use public
  exports; fixtures never become exported production capabilities.
- A temporary forwarder for a moved private path needs an exact consumer, a
  removal condition and an owner.

## Tests and fixtures

- Colocate unit, contract and owned integration tests with their scope. One test
  may cover several files; matching basenames are not required.
- `testing/` holds scoped support fixtures, not a parallel production system or
  a replacement for colocated tests. Share a package fixture only when several
  scopes need it.
- Product journeys stay in `e2e/`. Framework routes stay thin and delegate to
  tested feature scopes.
- Effect-owned behavior uses deterministic layers, clocks and scoped resources.
  Native, transport and storage contracts still need real-boundary tests.
- Changing directory depth means updating runner discovery, compiled test paths,
  source maps, build inputs and fixture paths. Prove that a nested sentinel test
  runs and that a failing one fails the runner. A zero-test run is not success.

## Framework and native code

- Expo Router and Next.js route trees keep their framework filenames; do not add
  index routes to satisfy the barrel rule. Route behavior lives in feature
  scopes.
- Generated declarations, executable bootstrap and test-support folders get only
  their rule-specific treatment; ordinary feature code is not exempt.
- Rust uses idiomatic modules and colocated Rust tests; Swift and other native
  files keep their platform boundary. No TypeScript indexes in native code,
  generated output, assets or documentation. ESLint checks do not cover Rust or
  Swift organization.

## Responsibility map

The same domain name may appear in several layers, but each layer owns a
different responsibility. An interaction schema, SDK request, Node handler and
view are not four implementations of answer authorization.

| Owner                  | Responsibility                                                                                    | Must not own                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `packages/protocol`    | Operation metadata, schemas, errors, events, receipts and exposure policy                         | I/O, runtime services, client rendering or Node handlers                |
| `packages/sdk`         | Typed requests, correlation/output verification, cancellation and explicit transports             | Business authorization, durable storage, implicit Node startup          |
| `services/node`        | Authentication/authorization, durable state, execution, event order and authoritative projections | Client-local focus, drafts or rendering                                 |
| `packages/client-core` | Portable client use cases, recovery and bounded projections over SDK                              | Another transport, native APIs, durable authority or worker supervision |
| `apps/cli`             | Parsing, SDK-backed command execution and bounded output                                          | Hidden orchestration or a parallel backend                              |
| `apps/client`          | Rendering, local presentation state and explicit platform adapters                                | Direct Node transport/storage, model-controlled authority               |
| `apps/desktop`         | Native host capabilities and platform transport/lifecycle adapters                                | Business-operation implementation                                       |
| `packages/agent`       | Official worker integration and admitted resource/operation ports                                 | Independent task truth or ambient authority                             |

Product requests go through public SDK operations to the Node. Rendering and
pure local selection may stay plain TypeScript; Effect owns non-trivial request,
stream, admission, deadline, cleanup and cancellation behavior. Keep standard
`AbortSignal` and the SDK public facade; do not expose raw Effect types from the
SDK.

## Remaining target splits (SO6)

Create these only with the work that needs them. `container.*` and execution
`workspace.*` keep their meaning until the R1b naming migration.

- **SDK:** split `node/` into `discovery/`, `transport/` and `observation/`, and
  `voice/` into `orchestrator/`, `managed-turn/` and `pi-relay/`. Preserve the
  voice subpaths and package declarations, and keep authored request-specific
  binding checks when consolidating mutation-uncertainty handling.
- **Node:** move the flat `runtime/node-api-*` files into `runtime/node-api/`
  with `http/`, `observation/` and `admission/`; split `storage/` into
  `database/`, `journal/` and `migrations/`. Domain persistence lives with its
  domain; database ownership, transactions, the journal and migrations stay
  central. Never split an atomic write for folder symmetry, never change
  historical migration contents, and never make a runtime scope request-scoped
  because its handler moved.
- **Client:** keep `app/`, `features/`, `platform/` and `ui/`. Split large
  features by behavior, for example `features/workspace/` into `shell/`,
  `navigation/`, `selection/` and `inspector/`, and `features/voice/` into
  `capture/`, `connection/` and `managed-turn/`. Platform APIs and provider
  adapters stay at the platform edge. Reuse the Tamagui design system
  ([decision](./decisions.md#d-054)).
- **Client core:** add `observation/` with its vertical slice. Recovery stores
  are bounded, ephemeral and owned above the component they serve; they never
  become server truth.
- **CLI:** keep command-family scopes and a dependency-light help path; root
  command composition goes in named modules.

## ESLint enforcement

The [`maia-source/layout` rule](../scripts/eslint/source-organization/rules.mjs)
is exported through [an export-only entry](../scripts/eslint/source-organization/index.mjs)
and composed at error severity in `eslint.config.mjs`,
`apps/client/eslint.config.mjs` and `apps/site/eslint.config.mjs`. It covers
JavaScript and TypeScript under `apps/*/src`, `packages/*/src` and
`services/*/src`, plus the site's `app/`, `components/` and `lib/`.

| Check              | Required behavior                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Source placement   | Only `index.ts` and `index.test.ts` may sit directly in a workspace `src/`.                                                     |
| Index contents     | `index.ts` holds only explicit named re-exports from a module source (or comments only for an empty surface).                   |
| Generic folders    | `common`, `constants`, `helpers`, `shared`, `types`, `utils`, `tests` and `__tests__` are rejected, case-insensitively.         |
| Scope entry        | An implementation file needs a sibling `index.ts`; a parent or child index does not count.                                      |
| Colocated tests    | An implementation scope needs a directly adjacent `.test` or `.spec` file; a test needs a sibling implementation or `index.ts`. |
| Inspection failure | An unreadable scope is an error.                                                                                                |

Exemptions cover only entry and test adjacency, never neighboring helpers:

- **Expo:** `index.tsx`, `_layout.tsx` and `+not-found.tsx` at any depth under
  `apps/client/src/app/`.
- **Site:** the `.js`, `.jsx`, `.ts` and `.tsx` forms of `page`, `layout`,
  `template`, `loading`, `error`, `global-error`, `not-found`, `default`,
  `route`, `robots`, `sitemap`, `manifest`, `opengraph-image`, `twitter-image`,
  `icon` and `apple-icon` at any depth under `apps/site/app/` or
  `apps/site/src/app/`. Route segment names are not treated as generic folders.
- **Bootstrap:** direct non-test files in a workspace's `src/bin/`.
- **Fixtures:** direct non-test files in a scope's `testing/` (including
  `src/testing/`); `testing/child/fixture.ts` and tests in `testing/` are not
  exempt.

`scripts/quality/lint-policy.mjs` requires each of the three configs to import
the canonical `sourceOrganization` export and compose it in its default
array. It also forbids inline ESLint comments, local rule overrides and
oversized sources; findings that predate the policy (including the local
overrides in the root and client configs) are held in
`scripts/quality/lint-policy-baseline.json`, which may only shrink. Do not
disable the layout rule inline, downgrade it, ignore source trees or add a
layout baseline.

Limits: the rule checks filenames and siblings. It does not prove that a scope
is meaningful, a test covers its sibling, an authorization boundary is right,
or a barrel adds no cycle. Those stay design review and build or contract
checks.

Tooling checks:

```sh
node --test scripts/eslint/source-organization/rules.test.mjs scripts/eslint/source-organization/discovery.test.mjs
pnpm test:tooling
pnpm typecheck:tooling
pnpm exec eslint scripts/eslint/source-organization --max-warnings 0
```

## Phases and acceptance

SO IDs are work-plan labels, not operations or runtime resources. Each owner
admits bounded work with exact files, criteria, independent review and recovery
evidence. Keep structural and behavioral changes separately reviewable. The
final gates are always `pnpm check:quality` and `pnpm test`; a scoped pass must
report unrelated failures and is not release qualification.

### SO0 — baseline and ownership

Repeated for each admission. Record the exact revision, dirty-file hashes,
public exports, operation IDs, runner discovery, dependency boundaries and
relevant artifact and startup sizes. Separate pre-existing failures from new
ones and rerun the parity checker instead of reusing old findings. **Exit:** a
reproducible baseline and an agreed scope.

### SO1 — parity and status closure

**Owners:** protocol/SDK, CLI inventory and quality tooling. Repair the parity
checker's inputs (`scripts/quality/registry-parity.mjs`), verify every exposed
command and SDK binding, and update help identities. Consolidate metadata around
the protocol registry without removing authored response-binding and authority
checks. **Exit:** parity passes for the current surface; component docs keep
source-present, integrated, verified and release-qualified apart. Maps to R0.

### SO1a — tooling hardening before structural migration

**Owners:** quality/ESLint, hook and build-tooling owners with each package's
runner and framework owners. No new package, dependency or policy framework.
Closed already: lint-cache inputs (`turbo.json` lint tasks include the root
config and `scripts/eslint/source-organization/**`, tested by
`scripts/quality/turbo-lint-inputs.test.mjs`) and framework routes at any depth
(rule fixtures for nested Expo and Next routes). Open gaps:

1. **Test discovery.** The CLI runner collects `.test-dist/**` recursively, but
   the client and SDK runners list folders or files explicitly and
   `packages/client-core` collects one level deep, so a new nested test folder
   is silently skipped. **Acceptance:** each package's normal runner collects
   newly nested tests, and an isolated failing nested sentinel returns nonzero.
   Built-artifact and E2E runners stay separate.
2. **Dependency boundaries.** The layout rule does not check imports.
   **Acceptance:** positive and negative fixtures for public scope entries,
   self-index imports, cross-package `src/` or `dist/` access, and production
   imports of tests or test support, across import and re-export forms. Cycles
   and browser/native isolation fail the owning graph or build checks.
3. **Config-policy agreement.** The root and client configs keep local rule
   overrides that lint-policy forbids (held in the baseline). **Acceptance:**
   all three configs satisfy the policy without exceptions; shared-rule false
   positives are fixed at their owner with regressions.
4. **Staged-tree correctness.** `scripts/hooks/staged-files.mjs` lists only
   added, copied, modified and renamed paths, and staged text is checked
   against working-tree siblings, so unstaged indexes or tests can satisfy a
   commit and deletions escape scope checks. **Acceptance:** isolated Git
   fixtures for partial staging, unstaged-only siblings, staged deletions and
   renames, and complete staged scopes; never modify the developer's index.
5. **Trustworthy rule fixtures.** `rules.test.mjs` keeps only
   `maia-source/layout` messages, so a parse error or ignored file can pass as a
   positive fixture. **Acceptance:** assert the file was linted without fatal
   errors before comparing layout diagnostics; malformed and ignored fixtures
   fail; valid fixtures still run all three real configs.

Review rule (not mechanical): an empty test file satisfies adjacency and an
empty index satisfies the entry check, so reviewers check each scope's real
responsibility, consumers, public surface and executed tests. Do not require one
test per file or assertion counts.

**Exit:** independent review of the shared checks and each admitted package's
runner cases; remaining package cases recorded and rerun before their own
migrations.

### SO3 — request and mutation lifecycle

**Owners:** SDK request boundary and client-core Effect owners. Today request
and controller orchestration is split across Effect, Promise code and React
hooks, and mutations normalize uncertain acknowledgements differently.
Centralize non-trivial orchestration, cancellation and cleanup in Effect behind
the existing facade and `AbortSignal`. Share mutation-outcome normalization
while keeping operation-specific scope, digest, revision and command binding;
reconcile the original command ID, never retry an unknown mutation under a new
one. **Exit:** tests for pre-dispatch cancellation and rejection, post-dispatch
loss, cancellation and timeout, malformed envelopes, correlation mismatch,
replay, original-key retention and unmount cleanup, each defect reproduced
without the fix first.

### SO4 — independent client selection and voice ownership

**Owners:** protocol → SDK → Node → CLI → client-core/client and voice adapters.
Today UI selection calls `workspace.select` on the singleton active Workspace
context, and the Node voice orchestrator keeps at most four contexts
(`MAX_ACTIVE_VOICE_CONTEXTS`), evicting the oldest on refresh. Separate local
navigation from immutable command target and authority snapshots; replace the
global eviction with bounded client- or Session-owned admission that rejects
excess work explicitly. **Exit:** two independently selected clients, repeated
refresh by one without invalidating the other, stale and wrong-owner denial,
target-switch races, reconnect and disconnect without cancelling durable work;
the multi-client minimum qualified through DF-28. Maps to R1/R7.

### SO5 — observation latency and fairness

**Owners:** Node observation/storage and SDK subscription owners, then client
projections. Today an empty journal read waits for the 5-second heartbeat
(`NODE_API_OBSERVATION_HEARTBEAT_MS`) before reading again. Wake readers on
commit independently of the heartbeat, with the journal as replay authority; use
bounded per-observer queues, explicit slow-consumer gaps, resets and
disconnects, and control reserves. Client callbacks never backpressure workers.
**Exit:** an event-after-empty-read regression; authenticated snapshot, replay,
gap and cancellation tests; malformed frames, slow consumers, reconnect storms
and bounded memory under overload; committed-to-visible p95 under 250 ms on
Desktop and 500 ms on mobile on qualified profiles, and at most 10% p95
regression for healthy, control and worker traffic (DF-28). Maps to R1/R9.

### SO6 — client separation and remaining scopes

**Owners:** client-core and renderer/platform owners, then protocol, CLI, agent
and Node scope owners. React renders; Effect services own resource workflows;
platform adapters translate capabilities, not business policy. Deliver the
[remaining splits](#remaining-target-splits-so6) and remove temporary forwarders
after their last consumer. **Exit:** per-scope unit and contract tests, built
boundaries, renderer, accessibility and native checks where relevant, no
forbidden imports or cycles, and no artifact or startup growth without measured
justification.

### SO7 — deterministic presentation, AI mode, qualification

**Owners:** protocol/SDK/Node and client presentation owners, after R9a's
dependency, Effect Schema and catalog admission and the SO4/SO5 contracts
([decision](./decisions.md#d-052)). Map mounted product views to real
SDK operations; qualify the official json-render packages, transitive closure,
licenses and renderer parity before installing them. Build deterministic
composition first, then bounded Jev ranking after R10a. Trusted confirmations
stay authored; a provider outage keeps manual views and control and reports AI
mode unavailable under the
[shared readiness contract](./maia-swarm/architecture.md#roles-and-readiness).
**Exit:** PF-27/DF-27 view parity and PF-28/DF-28 isolation and fairness,
malformed stream handling, UI crashes, Jev outage, native, accessibility and
reconnect evidence.

## Verification for each scope

1. Read the scope's code, callers, schemas, state owner, tests and component
   rules; capture a baseline and claim exact files.
2. Keep moves separate from behavior changes; keep a move map and the original
   export identity.
3. Run formatting, lint, types, colocated tests, registry parity, nested
   discovery and affected public import and declaration tests.
4. Exercise affected behavior and failure paths at the real boundary (SQLite,
   authenticated transport, built CLI, Node or native host) when those contracts
   change.
5. Measure artifact size, dependency graph, CLI cold start and renderer startup
   when entrypoints or bundling change.
6. Check documentation links and status; later edits invalidate earlier checks.
7. Keep redacted logs, commands, toolchain, hashes and skipped checks outside
   build cleanup.

Roll back only the exact owned patch, never a shared checkout or another
owner's work. A layout rollback never rolls back live data, processes or
schemas.
