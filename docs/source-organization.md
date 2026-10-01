# Scope-first source organization and remediation plan

## Status and authority

This is the user-approved source layout and architecture-remediation plan. The
ESLint enforcement described below is tooling, not evidence that production code
has been migrated or that the runtime findings have been fixed. Existing layout
violations must remain visible as errors until their owning scopes are migrated.
A passing fixture or a new folder is not release qualification.

[Repository rules](../AGENTS.md) retain the authority, Effect, dependency and
verification requirements. This document owns the detailed folder convention and
migration plan; [R0a in the roadmap](../ROADMAP.md#r0a--scope-first-organization-and-architecture-remediation)
owns its delivery sequence. Component READMEs own current implementation status.
Do not maintain a second operation catalog or copy these rules into every folder.

The authorized implementation for this change is documentation and ESLint
configuration/rules/tests. Production file relocation, business behavior changes,
new dependencies, live providers, service restarts and storage migrations are not
performed by this change. Admit those separately through the phases below.

## Design principles

A **scope** is one named responsibility: interaction, terminal control, observation,
connection discovery, or another actual product/platform concept. It is not a
folder for all types, all services, or all components across unrelated features.

- Keep the existing packages. Add a package only for a demonstrated shared boundary
  with at least two real consumers, not to make the tree symmetrical.
- Put implementation, private models, policies, fixtures and tests beside their
  owner. Split a large scope by independent lifecycle, trust or behavior, not by
  file count alone.
- Every ordinary implementation folder exposes a small export-only `index.ts`.
  Container folders containing only child scopes need no ceremonial index.
- Do not create empty scopes, one folder per function, forwarding chains with no
  consumers, or mandatory service/controller/repository layers for small features.
- Names describe responsibilities. `interaction-recovery.ts` is useful;
  `helpers.ts` is not a substitute for identifying the owner.
- Moving files must preserve public imports, operation IDs, wire meanings,
  database identities, receipts, confirmations and resource lifetimes.
- Simplify duplicated lifecycle and metadata handling, not authentication,
  revision checks, containment, cleanup, bounds or independent verification.

## Folder contract

### Small and growing scopes

A small scope needs only its implementation, public entry and colocated tests:

```text
interaction/
├── index.ts
├── interaction-client.ts
└── interaction-client.test.ts
```

Grow by real responsibilities, not a mandatory template:

```text
interaction/
├── index.ts
├── interaction-service.ts
├── interaction-service.test.ts
├── interaction-recovery.ts
├── interaction-recovery.test.ts
└── testing/
    └── interaction-fixture.ts
```

A larger voice scope may have `capture/`, `connection/` and `managed-turn/` because
those own different resources and tests. Do not add all three unless the behavior
exists. A private type stays with its implementation unless a second real module
needs the same contract. A scoped `policy.ts` may hold limits shared within that
scope; a repository-global constants barrel must not.

### Export-only indexes

An index exposes explicit names from the owner; it does not implement anything:

```ts
export { makeInteractionClient } from "./interaction-client.js";
export type { InteractionClient } from "./interaction-client.js";
```

Do not put declarations, imports followed by exports, default expressions,
initialization, schema construction, layer assembly, registry construction or
request handlers in `index.ts`. Avoid wildcard exports; every exported name is an
intentional public commitment. Put client assembly in a named module such as
`local-node-client.ts`, and registry assembly in the registry's owning module.
Use the package's current module-resolution convention, including `.js` specifiers
for compiled Node ESM where required.

A source root may expose its package through `src/index.ts` and test that public
surface with `src/index.test.ts`. Ordinary implementations and their tests belong
inside scopes, not beside a giant root entry. Executable startup belongs in
`bin/` or a named composition module. Framework-required route and entry filenames
are not a reason to add runtime behavior to an ordinary scope index.

### Import direction

- Within a scope, import the implementation file directly. Do not import that
  scope's own index back into its implementation.
- Across scopes, use the owning public entry. A parent composition module may
  assemble child scope entries, but children do not import that parent index.
- Across packages, use declared package exports, never another package's `src/`
  or `dist/` filesystem path.
- Keep Node-only transport/discovery under the explicit SDK Node subpath. Never
  re-export it from the transport-neutral SDK root or a shared UI index.
- Keep dependency direction acyclic. An export-only barrel can still create a
  cycle or pull a native dependency into a browser bundle; syntax is not proof of
  architectural safety.
- Tests may exercise private files in their own scope. Boundary tests exercise
  public exports. Fixtures do not become exported production capabilities.

No new package subpaths are implied by the internal directory tree. Preserve
existing `package.json` exports while changing their build targets deliberately.
Avoid permanent compatibility wrappers for private source paths; temporary
forwarders need an exact consumer, removal condition and owner.

### Tests and fixtures

Colocate unit, contract and owned integration tests with their scope. A test may
cover several files in that scope; identical implementation/test basenames are
not mandatory. A scope-wide test must identify what it verifies.

- `testing/` is for scoped support fixtures, not a parallel production system or a
  replacement for colocated tests. Share a package fixture only when multiple
  scopes actually need it.
- Keep true product journeys in the existing `e2e/` boundary. Do not move unit
  cases there to avoid folder rules.
- Framework routes stay thin and delegate behavior to tested feature scopes.
- Tests for Effect-owned behavior use deterministic layers, clocks and scoped
  resources. Native/transport/storage contracts still require their real-boundary
  tests; a directory move does not lower the proof floor.
- Changing directory depth requires updating runner discovery, compiled test
  paths, source maps, build inputs and fixture paths. Prove that a nested sentinel
  test is collected and that an intentionally failing one makes the runner fail
  in an isolated fixture. A zero-test run is not success.

### Framework and language boundaries

Keep narrowly identified framework adapters rather than blanket application
exemptions. Expo Router and Next.js route trees use framework-required filenames;
route directories must not gain extra index routes merely to satisfy a barrel
convention. Keep route behavior in feature scopes. Generated declaration files,
executable bootstrap and test-support directories need only their documented,
rule-specific treatment; ordinary feature code is not exempt.

Rust uses idiomatic modules and colocated Rust tests. Swift and other native files
retain their owning platform boundary. Do not create TypeScript indexes in native
code, generated output, assets or documentation folders. ESLint's TypeScript/
JavaScript checks do not establish Rust/Swift organization or runtime safety.

## Responsibility map

The same domain name may occur at several layers, but its authority must not be
copied. For example, an interaction schema, SDK request, Node handler and view are
different responsibilities, not four implementations of answer authorization.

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
| `packages/telemetry`   | Existing bounded observability capabilities                                                       | Another state store or unrestricted content logging                     |

Product requests follow public SDK operations to Node. Rendering and pure local
selection may remain ordinary TypeScript; Effect owns non-trivial request,
stream, admission, deadline, cleanup and cancellation behavior. Retain standard
`AbortSignal` and the existing SDK public facade; do not expose raw Effect
implementation types from the SDK as a shortcut for internal consolidation.

## Target layouts

These trees show destinations, not folders to create in advance. Every ordinary
implementation scope has the index and tests described above. Preserve current
`container.*` organization and execution `workspace.*` meanings until R1b's
versioned naming transition; this source reorganization does not rename them.

### Protocol

Keep existing concept folders and migrate remaining root implementations into
semantic owners such as `envelope/` and `configuration/`. Keep Effect Schema
composition private and expose only the existing Maia-owned parser/type facade.
The static operation registry is one owner, not one new registry per client.
Historical compatibility exports remain governed by their public contract.

### SDK

```text
packages/sdk/src/
├── index.ts
├── client/                 # local-node client composition
├── request/                # request execution and mutation-outcome policy
├── container/
├── project-workspace/
├── session/
├── interaction/
├── terminal/
├── execution/
├── voice/
│   ├── orchestrator/
│   ├── managed-turn/
│   └── pi-relay/
└── node/
    ├── index.ts
    ├── discovery/
    ├── transport/
    └── observation/
```

`@maiaos/sdk/node` remains an explicit platform entry, not a root export. Preserve
existing voice subpaths and package declarations. Keep authored request-specific
binding checks when consolidating generic mutation uncertainty handling.

### Client core

```text
packages/client-core/src/
├── index.ts
├── node-status/
├── portfolio/
├── interaction/
├── terminal/
├── workspace-scope/
└── voice/
```

Add `observation/` and `presentation/` only with their admitted vertical slices.
Separate local selection from exact command authority without changing old wire
semantics in a file-move patch. Client recovery stores are bounded, ephemeral and
owned above the relevant component remount; they never become server truth.

### Node

```text
services/node/src/
├── index.ts
├── bin/
├── command-line/
├── application/
├── project-workspace/
├── session/
├── interaction/
├── terminal/
├── voice/
├── runtime/
│   ├── node-api/
│   │   ├── index.ts
│   │   ├── http/
│   │   ├── observation/
│   │   └── admission/
│   ├── process/
│   └── startup/
└── storage/
    ├── database/
    ├── journal/
    └── migrations/
```

Other existing contexts, including agent, provider, configuration, execution and
harness, stay with their owners. This abbreviated tree is not a deletion list.
Domain-specific persistence belongs with its domain; shared database ownership,
transaction capability, journal and migrations remain centralized. Do not split
an atomic write into independently committed service calls for folder symmetry.
Keep historical migration contents/checksums unchanged. Runtime scopes must not
become request-scoped merely because handlers move closer to transports.

### Client, CLI and platform code

Keep the existing `app/`, `features/`, `platform/` and design-system `ui/` boundary.
Subdivide large real features by independent behavior:

```text
features/workspace/          features/voice/
├── index.ts                ├── index.ts
├── shell/                  ├── capture/
├── navigation/             ├── connection/
├── selection/              └── managed-turn/
└── inspector/
```

Pure presentation models and feature-specific hooks stay with their feature;
request/resource lifecycles move to the appropriate existing Effect owner.
Platform detection, Tauri/Expo/native APIs and provider adapters stay at the
platform edge, not in shared components. Reuse the existing Tamagui design system;
json-render does not introduce another token system or remove authored accessible
components. The CLI keeps command-family scopes and a dependency-light help path.
Move root command composition into named modules, not into export-only indexes.
Worker and telemetry code follow the same owned-scope convention without adding
new package boundaries. Script/tooling scopes may use export-only `index.mjs`;
the production source-layout rule's exact coverage is described below.

## Remediation inventory

The September 20 review identified the following work. These are source-backed
observations at that review, not permanent current-failure counts. SO0 must
recheck each finding against the exact current target, especially peer changes.

| Finding                                                                                                       | Source owner to recheck                                                                                                                                                | Required outcome                                                                       | Delivery      |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------- |
| UI selection mutates the singleton active Workspace context and can invalidate another client's voice context | `apps/client/src/features/workspace/workspace-scope-boundary.tsx`; `services/node/src/project-workspace/storage/context.ts`; `services/node/src/voice/orchestrator.ts` | Independent local selection; explicit authorized command/voice targets                 | SO4 / R1 / R7 |
| Global four-entry voice-context retention evicts older contexts on refresh                                    | `services/node/src/voice/orchestrator.ts` and its tests                                                                                                                | Owned bounded admission; one client cannot evict another's active context              | SO4 / R1 / R7 |
| Empty observation reads wait for a five-second heartbeat before the next journal read                         | `services/node/src/runtime/node-api-observation.ts`; `packages/protocol/src/local-node/policy.ts`                                                                      | Commit wake-up separate from heartbeat, bounded delivery and measured latency          | SO5 / R1 / R9 |
| Registry parity reported five present interaction methods as missing plus stale help counts/digest            | `scripts/quality/registry-parity.mjs`; `packages/sdk/src/index.ts`                                                                                                     | Actual surface parity, checked metadata and accurate implementation status             | SO1 / R0      |
| Request and controller lifecycle orchestration is split across Effect, Promise code and React hooks           | `packages/sdk/src/maia-client.ts`; `apps/client/src/features/terminal/use-terminal-session-controller.ts`                                                              | One Effect owner per I/O lifecycle; thin rendering/adapters                            | SO3 / SO6     |
| Interaction mutations normalize uncertain acknowledgements differently from container confirmations           | `packages/sdk/src/interaction.ts`; `packages/sdk/src/container.ts`                                                                                                     | Shared uncertainty policy, exact operation-specific response checks retained           | SO3           |
| SDK/Node READMEs disagree about source-present Project/container slices                                       | Component READMEs and existing CLI metadata handlers                                                                                                                   | Separate source availability, integration, verified evidence and release qualification | SO1 / R0      |

The review did not demonstrate duplicate mutation replay, runtime compromise, or
an end-to-end performance result. Retained terminal code is not necessarily a
mounted product feature. Inspect current callers and qualification status before
assigning runtime impact. Do not implement existing candidates a second time.

## Delivery phases and acceptance

SO IDs are work-plan labels, not operations or new runtime resources. Owners admit
bounded work with exact files, criteria, independent review and recovery evidence.
Keep the primary owner through review/rework. Preserve paused work and file claims.
Structural and behavioral changes should be separately reviewable.

### SO0 — baseline and ownership

**Entry:** explicit scope and current owner coordination. **Owner:** integration
and affected component owners. Record exact revision plus dirty-file hashes,
public exports, operation IDs, runner discovery, dependency boundaries and
relevant artifact/startup sizes. Separate pre-existing failures from changes made
by this work. Rerun the parity checker rather than carrying forward the old nine
findings as a current result. Inventory legacy layout errors without suppressing
them. **Exit:** retained reproducible baseline and an agreed first scope.

### SO1 — parity and status closure

**Entry:** SO0. **Owners:** protocol/SDK, CLI inventory and quality tooling.
Repair actual missing checker inputs, verify every exposed command/SDK binding,
then update expected help identities. Consolidate metadata around the existing
protocol registry; generate or mechanically check projections without removing
authored response binding and authority checks. Update existing component status
rather than inventing another status ledger. **Exit:** parity passes for the exact
current surface; every added operation retains applicable contract tests; docs
separate source-present, integrated, verified and release-qualified. Maps to R0.

### SO1a — tooling hardening before structural migration

**Planned, not implemented by this documentation update.** The follow-up review
found the eight gaps below through source/configuration inspection, a Turbo
SDK-lint dry-run and isolated layout probes. These are observations of that
working-tree snapshot, not permanent failure counts; recheck them under SO0.
Passing layout fixtures does not establish complete test execution or dependency
isolation. The current enforcement and exceptions below remain unchanged until
this phase is implemented and verified.

**Entry:** SO0; coordinate with SO1 where runner and registry work overlap.
**Owners:** existing quality/ESLint, hook and build-tooling owners, with each
package's runner and framework owners. Extend existing capabilities; no new
package, dependency, generic policy framework or production migration is implied.

1. **Test discovery — package test scripts.** The CLI's explicit runner omitted
   a colocated test (`src/bootstrap/trusted-confirmation.test.ts`, since removed
   with its unused prototype), with no importing test found;
   client patterns select specific shallow folders, while the site's normal
   runner selects `tests/` rather than colocated source tests. Inspect imports as
   well as command arguments: the CLI operation-registry test is imported by
   other tests and must not be misclassified as unexecuted.
   **Acceptance:** the normal unit/contract runner for each affected package
   collects its existing suite and newly nested tests; an isolated newly nested
   failing sentinel returns nonzero. Restore omitted coverage and update compiled
   paths/build inputs together. Keep built-artifact and E2E runners separate;
   neither an empty test file nor a zero-test run proves coverage.
2. **Lint-cache correctness — `turbo.json`.** The SDK-lint dry-run omitted the
   root ESLint configuration and `scripts/eslint/source-organization/**` from its
   task/global file inputs despite caching being enabled.
   **Acceptance:** shared config/rule changes alter affected lint task hashes and
   cannot reuse results produced under older rules. Cover root/client/site
   composition and task-specific overrides; unchanged inputs remain reusable.
   Prove invalidation in an isolated fixture, not by clearing the shared cache.
3. **Dependency boundaries — source-organization and existing quality checks.**
   Cross-scope private imports and implementation imports of their own index
   passed the layout rule; resolved ESLint configs did not enforce these scope
   boundaries or cycles. Existing renderer restrictions are not a complete
   dependency contract.
   **Acceptance:** positive and negative fixtures cover public scope entries,
   self-index imports, cross-package `src/`/`dist/` access, and production imports
   of tests or test-support modules. Cover applicable import/re-export forms and
   platform resolution. Cycle and browser/native isolation regressions fail the
   owning graph/build checks; do not present filename checks as that proof.
4. **Configuration-policy agreement — root/client ESLint and lint-policy.**
   Policy inspection rejected local rule overrides in `eslint.config.mjs` and
   `apps/client/eslint.config.mjs`.
   **Acceptance:** real root/client/site configurations satisfy the owning policy
   and compose the shared architecture floor at error severity. Resolve genuine
   shared-rule false positives at their owner with regressions and required
   review; do not legalize the conflicts with blanket exceptions, local
   suppressions or weakened acceptance. Historical migrations remain unchanged.
5. **Staged-tree correctness — `scripts/hooks/pre-commit.mjs`,
   `scripts/hooks/staged-files.mjs` and sibling inspection.** Staged text is
   linted against working-directory siblings, while deleted paths are excluded
   from the staged candidate list. Unstaged indexes/tests can therefore satisfy a
   commit that does not contain them, and deletions can escape scope checks.
   **Acceptance:** isolated Git fixtures cover partial staging, unstaged-only
   siblings, staged deletions and renames, and complete valid staged scopes.
   Validate the resulting staged tree and all affected scopes while preserving
   existing staged-content checks; never modify the developer's index to test it.
6. **Framework-aware scope rules — `frameworkEntry` and generic-directory
   checks.** A nested Expo `app/account/index.tsx` required an extra barrel/test;
   Next's valid `app/common/page.tsx` failed the generic-directory rule.
   **Acceptance:** tested framework-required route conventions work at admitted
   depths without manufacturing extra routes or barrels. Distinguish URL segments
   from generic implementation buckets. Adjacent ordinary helpers remain subject
   to scope checks, and behavior stays in tested feature owners. Admit narrow
   framework cases through the canonical rule/tests/documentation together, not a
   blanket route-tree exemption.
7. **Meaningful scopes and tests — sibling checks and design review.** Empty
   test files satisfied adjacency, and an empty index satisfied the public-entry
   requirement for an otherwise detached test directory. This is a mechanical
   limitation, not behavioral verification.
   **Acceptance:** review the pilot's actual responsibility, consumers, public
   surface and executed behavior tests. Clarify private modules versus scope
   boundaries without introducing a blanket private-folder exemption. Retain
   export-only indexes for ordinary scopes and the existing child-only container
   exception; reject ceremonial empty scopes and forwarding chains. Do not impose
   one test per implementation file or brittle assertion-count heuristics. New
   capabilities follow existing protocol/SDK/Node/CLI contracts and parity checks,
   not a new plugin framework. Check cycles, artifact size and lazy startup when
   public entries change; export-only syntax alone does not preserve them.
8. **Trustworthy rule fixtures — `rules.test.mjs` message filtering.** The helper
   discards diagnostics other than `maia-source/layout`, so parser errors or an
   ignored file can look like a passing positive fixture.
   **Acceptance:** assert that the intended file was actually linted and has no
   fatal parse errors before comparing layout diagnostics. Deliberately malformed
   and ignored fixtures must fail that success assertion; valid fixtures must
   still exercise all three real configs. Separate unrelated style diagnostics
   without silently discarding parser/configuration failures.

**Exit:** retained evidence and independent review cover the shared tooling checks
and each admitted package's applicable runner/platform cases. Record remaining
package cases explicitly; rerun their acceptance before their own migrations.
SO2 requires accepted SO1a evidence for its affected surface. This gate establishes
trustworthy checks, not zero legacy layout errors: keep those errors visible and
owned by SO2/SO6 rather than requiring a repository-wide rewrite to start a pilot.
The full repository gates remain mandatory for final acceptance; a scoped pass
must report unrelated failures and is not release qualification.

### SO2 — one structural pilot, then incremental scope migration

**Entry:** SO0/SO1 and accepted SO1a checks for the pilot's affected surface.
**Owner:** SDK initially;
choose a small currently unclaimed scope such as `container/`. Move implementation
and tests together, add its export-only index, update internal imports and public
export targets, and prove nested test discovery. Keep the public API and runtime
behavior unchanged. **Exit:** scoped lint/types/tests, public declaration/import
checks, copied-artifact/build checks where applicable and independent review.
Then repeat for request/client and client-core scopes. A pure move is not bundled
with a mutation-policy fix. No requirement to migrate every unrelated file first.

### SO3 — request and mutation lifecycle consolidation

**Entry:** verified requester contracts and SO2 structure where touched.
**Owners:** SDK request boundary and existing client-core Effect owners.
Centralize non-trivial request orchestration, cancellation and cleanup internally
in Effect. Keep the SDK facade/AbortSignal compatibility and narrow native Promise
adapters. Share mutation-outcome normalization while preserving operation-specific
scope, digest, revision and command binding. Reconcile the original command ID;
never retry an unknown mutation with a new identity. **Exit:** tests for known
pre-dispatch cancellation/rejection, post-dispatch loss/cancellation/timeout,
malformed envelope/output, correlation mismatch, replay, original-key retention
and unmount cleanup. Reproduce behavioral defects without the fix in isolated
fixtures, then prove the corrected behavior and affected existing operations.

### SO4 — independent client selection and voice ownership

**Entry:** explicit versioned protocol admission; SO3 where needed. **Owners:**
protocol -> SDK -> Node -> CLI -> client-core/client and applicable voice adapters.
Separate local navigation from immutable command target/authority snapshots.
Replace refresh-driven global eviction with bounded client/session-owned context
admission. Reject excess work explicitly rather than silently evicting another
active client's context. Preserve revisions, authorizations, cancellation and
current wire meanings; coordinate R1b separately. **Exit:** two independently
selected clients, repeated refresh by one without invalidating the other, stale
and wrong-owner denial, target-switch races, reconnect and disconnect without
cancelling admitted durable worker work. Qualify the declared multi-client minimum
through DF-28; increasing a global constant alone is not isolation. Maps to R1/R7.

### SO5 — observation latency and fairness

**Entry:** journal/cursor contracts and owned stream admission. **Owners:** Node
observation/storage and SDK subscription boundaries, then client projections.
Wake journal readers on commit independently of heartbeat scheduling, with the
journal remaining the durable replay authority. Use bounded non-blocking queues
per observer, explicit slow-consumer gaps/resets/disconnects and control reserves.
Do not let client callbacks or a shared fanout buffer backpressure workers.
**Exit:** deterministic event-after-empty-read regression, real authenticated
snapshot/replay/gap/cancellation tests, malformed/oversized frames, slow consumers,
reconnect storms, shutdown/cleanup and bounded memory under overload. Measure
committed-observation-to-visible p95 below 250 ms Desktop / 500 ms mobile on the
qualified profiles, and DF-28's at-most-10% matched healthy/control/worker p95
regression. Preserve the declared workload; no hidden dropped events or relaxed
budgets. Maps to R1/R9 and PF-28/DF-28.

### SO6 — client separation and remaining source migration

**Entry:** admitted contracts for each touched feature; no all-at-once prerequisite.
**Owners:** client-core, renderer/platform owners, then protocol/CLI/agent/Node
scope owners. React renders and synchronizes presentation; Effect services own
applicable resource workflows; platform adapters translate capabilities, not
business policy. Finish scoped moves and remove temporary internal forwarders
only after their last consumers migrate. Keep CLI help dependency-light and
retain public exports, native splits and runtime lifetimes. **Exit:** per-scope
unit/contract tests, affected built boundaries, renderer/accessibility/native
checks where relevant, no forbidden imports/cycles, and no increase in artifact
or startup cost without measured justification. Full structural completion needs
zero outstanding layout errors, not an allowlist of the remaining files.

### SO7 — deterministic presentation, AI mode, qualification

**Entry:** R9a's dependency/Effect Schema/catalog admission and the applicable
SO4/SO5 contracts. **Owners:** existing protocol/SDK/Node and client presentation
owners. Inventory mounted product views and map their actions to real SDK
operations. Qualify exact official json-render packages, transitive closure,
licenses and renderer parity before installation. Build deterministic composition
first, migrate supported views incrementally, then add bounded Jev candidate
selection/ranking after R10a. Trusted confirmations and specialized renderers stay
authored; provider-down preserves manual views/control and reports affected AI mode
unavailable under the [shared readiness contract](./maia-swarm/architecture.md#roles-and-readiness). **Exit:** PF-27/DF-27 view parity and
PF-28/DF-28 isolation/fairness, malformed stream/generation handling, UI crashes,
Jev outage, native/accessibility/reconnect evidence and independently reviewed
artifacts. Existing remote execution, containment, owner-aware conversations,
learning and release gates remain separate prerequisites, not implied by folders.

## ESLint enforcement and limits

The repository-local source-organization configuration is additive to the existing
shared ESLint profiles. Root, client and site configurations must all compose it;
a package-local config must not silently drop the rules. Rules run at error
severity. Do not disable them inline, turn them into warnings, ignore legacy
source trees, or add a baseline that treats existing violations as acceptable.

The repository-local [`maia-source/layout` rule](../scripts/eslint/source-organization/rules.mjs)
is composed through an [export-only tooling entry](../scripts/eslint/source-organization/index.mjs)
in the root, client and site ESLint configurations. It applies to JavaScript and
TypeScript source under `apps/*/src`, `packages/*/src` and `services/*/src`, plus
the site's current `app/`, `components/` and `lib/` roots. It adds errors, not
shared-profile replacements or an automatic structural fixer.

| Check              | Required behavior                                                                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source placement   | Only `index.ts` and its `index.test.ts` public-surface test may sit directly at a workspace `src/` root. Ordinary implementations/tests belong in scopes.                                                                                         |
| Index contents     | `index.ts` permits explicit named value/type re-exports with a module source, not declarations, imports, initialization, wildcard/namespace exports or default expressions. An intentionally empty public surface may contain comments only.      |
| Generic folders    | Reject `common`, `constants`, `helpers`, `shared`, `types`, `utils`, `tests` and `__tests__` directories, case-insensitively, in covered source paths.                                                                                            |
| Scope entry        | An ordinary implementation file requires a regular sibling `index.ts`; a parent or child index does not substitute for the owning scope.                                                                                                          |
| Colocated tests    | Ordinary implementation scopes require directly adjacent `.test` or `.spec` source; a test in a nested or separate bucket does not satisfy that scope. Tests must remain with an implementation/public surface, not in detached test-only scopes. |
| Inspection failure | An unreadable scope is an error, not implicit compliance.                                                                                                                                                                                         |

Framework/support exemptions concern entry/test adjacency, not arbitrary
neighboring helpers. For framework route entries only, URL segment names are not
treated as generic source directories; ordinary helpers in those same directories
still fail the generic-directory check.

- Expo: `index.tsx`, `_layout.tsx` and `+not-found.tsx` under
  `apps/client/src/app/` at admitted route depths, not neighboring `helper.ts`
  or other filenames. Additional route patterns need an explicit tested admission.
- Site: under `apps/site/app/` or `apps/site/src/app/`, at any route depth, the
  `.js`, `.jsx`, `.ts` and `.tsx` forms of `page`, `layout`, `template`, `loading`,
  `error`, `global-error`, `not-found`, `default`, `route`, `robots`, `sitemap`,
  `manifest`, `opengraph-image`, `twitter-image`, `icon` and `apple-icon`.
- Bootstrap: direct non-test files in a workspace's `src/bin/`, not arbitrary
  nested folders.
- Fixtures: direct non-test files in a source scope's `testing/`, including
  package-wide `src/testing/`. `testing/child/fixture.ts` is not exempt, nor are
  tests placed in `testing/`. A support designation is a path convention, not
  proof that the contents are harmless or non-production.

A sibling source/index satisfies test colocation mechanically; the rule does not
prove that the test imports or covers it. Scope indexes may intentionally expose
nothing, but empty files are not a substitute for meaningful scope/test review.
Keep the owning rules and fixtures aligned when admitting another framework entry.
Build outputs retain existing ignores; no new production ignore or grandfathered
baseline is added.

The root `test:tooling` script quotes its recursive pattern so Node, not the shell,
finds nested tests. The colocated discovery regression proves shallow and nested
sentinels both run, a failing nested test returns nonzero, and the old unquoted
pattern misses that failure in an isolated tree. The rule fixtures use on-disk
layouts and all three actual ESLint configurations from workspace working
directories. Passing structural fixtures means no `maia-source/layout` errors;
it is not a claim that arbitrary fixture content passes every shared style rule.

Run the existing tooling checks with the pinned toolchain:

```sh
node --test scripts/eslint/source-organization/rules.test.mjs scripts/eslint/source-organization/discovery.test.mjs
pnpm test:tooling
pnpm typecheck:tooling
pnpm exec eslint scripts/eslint/source-organization --max-warnings 0
```

Configuration-integrity checks remain in the existing lint-policy owner. Each
inspected ESLint config must import the canonical `sourceOrganization` named
export at the correct relative path and compose it directly in its default-exported
config array; a local alias is allowed. Missing, unused and wrong-source imports
are rejected. Shared profiles, no inline overrides, strict ignore policy and
zero-warning lint scripts retain their existing requirements. This adds an
architecture floor; it does not approve existing local rule overrides.

ESLint cannot determine whether a product scope is meaningful, an authorization
boundary is correct, a test exercises behavior, or a barrel introduces a runtime
cycle. Those remain design review and affected build/contract checks unless a
specific tested rule covers them. Do not claim automatic cycle or full dependency
isolation enforcement from filename rules alone. Tests/fixtures outside production
source and non-JavaScript native code retain their existing owning checks.

Strict enforcement deliberately exposes legacy debt. The tooling change may pass
its own fixtures while whole-tree lint remains nonzero. Report the exact failing
rules/files and owning migration phase; do not call the repository clean or
release-qualified. Existing unrelated shared-profile/policy failures also remain
visible. Changes to a policy's owning instructions require authorization and
independent review, not a local workaround or removal of a safety check.

## Verification and reversible handoff

For each admitted scope:

1. Read its current code, callers, schemas, state owner, tests and component rules.
   Capture a baseline before editing; coordinate exact file claims.
2. Make structural moves separately from behavioral changes where practical. Keep
   a move map and original artifact/export identity; never rewrite old migrations.
3. Run formatting, lint and type checks, colocated tests, operation/registry parity,
   nested test-discovery checks and affected public import/declaration tests.
4. Exercise affected existing behavior and failure paths. Use real SQLite,
   authenticated transport and exact built CLI/Node/native boundaries when those
   contracts change; mocks prove only their own boundary.
5. Measure copied-artifact size, dependency graph, CLI cold start and renderer
   startup when a move changes entrypoints or bundling. Browser success is not
   physical native/device qualification.
6. Check documentation links/status and independently review the current file
   digest. Later edits invalidate affected checks and review evidence.
7. Retain redacted logs, commands, toolchain, file hashes, failures and recovery
   conditions outside scratch/build cleanup. Record skipped or blocked checks.

Use the repository's pinned Node/pnpm toolchain and existing runners. The final
repository gates remain `pnpm check:quality` and `pnpm test`; focused passes do not
replace them. Do not run live provider/audio/host tests without their separate
approval. Roll back only the exact owned patch or independently reviewed move
set, never reset a dirty shared checkout or another owner's work. A source-layout
rollback is not permission to roll back live data, deployed processes or a schema.

Recommended order: **parity/status closure and SO1a tooling hardening -> one
folder pilot -> SDK lifecycle consolidation -> client isolation -> observation
latency/fairness -> remaining scope migration -> deterministic json-render ->
Jev-backed AI mode -> qualification**.
Independent scopes may progress in parallel once their contracts and ownership
are clear; coordination must not create duplicate owners or implementation paths.
