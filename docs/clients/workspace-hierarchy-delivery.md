# Workspace hierarchy delivery

Status: historical hierarchy-slice contract and preserving-migration record, not
an open task list or release claim. The [remaining roadmap](../../ROADMAP.md),
[portfolio stories](./portfolio-user-stories.md), and [dogfood suites](./portfolio-dogfood.md)
own subsequent delivery. Keep these accepted contracts as regression obligations.

## Recorded baseline

The accepted container protocol/SDK, Node v35 and CLI slices are recorded in
commits `c96106c`, `e5dc919` and `72bc5d2`. Do not schedule their implementation
again. Project create/rename protocol/SDK and Node v36 source now also exists;
the CLI candidate and built integration test exist, but outstanding acceptance
and release qualification must be reconciled against current artifacts. Source
presence does not qualify the connected Desktop or repository-free execution
journey. These documentation updates do not rerun historical tests.

## User experience

Workspace → Projects → Sessions, with readable names and Maia Agent as the approved
worker. A Project may have no Git repository once its separate execution authority
is qualified. Technical identifiers belong in optional details, not ordinary
navigation. Voice and bounded automation were outside this original slice; they
are now planned in R7/R8 of the broader portfolio roadmap, not enabled by this
record. Other worker adapters, archive/delete and moving Projects between
Workspaces still require separate contracts.

## Preserve existing execution identity

An Execution Environment (legacy schema name `Workspace`) is a Project-owned
checkout environment. Its existing `workspace_*` identity is referenced by
sessions, receipts, events and other runtime records. It must not become an
organizational Workspace through an in-place rename or ID rewrite.

The accepted historical slice added a separate aggregate with wire name
`container` and identity `container_*`; Desktop calls it **Workspace**. Existing
`workspace.*` operations retain their execution meaning. Browsing organizational
Workspaces does not invoke `workspace.select` or retarget running sessions.

The approved vocabulary now reserves **Workspace** for organization and calls
execution roots **Execution Environments**. The future `container.*` →
`workspace.*` and execution `workspace.*` → `environment.*` changes follow the
[versioned naming contract](../reference/contracts.md#workspace-and-execution-environment-naming)
and [R1b](../../ROADMAP.md#r1b--workspace-and-execution-environment-naming).
This supersedes permanent Container/Execution Workspace product naming, not the
accepted compatibility guarantees or operation names recorded below. It does not
repeat the v35 migration, rewrite IDs or authorize a live migration.

## First bounded slice

The accepted slice added these six protocol operations, typed SDK bindings,
Node handlers and CLI commands:

- `container.list`
- `container.show`
- `container.create.preview`
- `container.create.confirm`
- `container.rename.preview`
- `container.rename.confirm`

Creation and rename require explicit confirmation bound to actor, exact normalized input, revision, expiry and target. Node owns proofs, validation, compare-and-set, idempotency and receipts. Reads are bounded. Duplicate display names are allowed; names are not identities. Rename changes the container label only, never a Project or filesystem path.

Keep existing `session.create`, `project.register`, and historical Project payloads wire-compatible. Registration must create its corresponding container internally within the same transaction, using the shared authoritative insertion path. Do not maintain a second registration implementation.

## Migration requirements

Use one additive, checksummed migration after schema 34. Each existing Project receives one deterministic container named from that Project. Do not merge unrelated Projects. An empty database remains empty until explicit creation.

Preserve existing Project, repository, checkout, Execution Environment (legacy Workspace) and session IDs. Preserve historical receipt/event payloads and Git filesystem identities. Do not rebuild execution tables or change runtime kinds in this slice.

Implement the Project-to-container relationship using a SQLite-safe additive constraint pattern. Prove unresolved or malformed historical identities fail closed and roll the migration back. Do not assume a table rebuild or foreign-key disabling is harmless.

Tests use disposable real SQLite databases: empty initialization, populated upgrade, identity/payload preservation, rollback, checksum mismatch, compatible registration, proof expiry/mismatch, conflicting command reuse, replay, stale rename and cancelled preview.

No live profile database migration occurs until these tests and independent review pass and an explicit backup/recovery procedure is prepared.

## Subsequent slices

This records the original sequence; current status and new work are in the
roadmap. Do not treat the following as a second queue.

1. Create and rename Projects within selected containers, keeping one authoritative writer; existing source is subject to its remaining acceptance gates.
2. Support repository-free Projects through a separately reviewed Node-owned directory identity and execution-authority contract. A missing Git repository must not mean skipping working-directory authorization or weakening containment.
3. Create and find Project-scoped Maia Agent sessions; preserve old session bindings and truthful start readiness. Creation is not proof that activation succeeded.
4. Deliver simple shared-client navigation and explicit create/rename flows after CLI-first real-boundary verification. Expand the Desktop transport allowlist only with tests and authority review.

The first slice alone does not provide Project insertion into user-created empty containers or the complete Desktop hierarchy. Those remain explicit follow-up work, not hidden disabled features presented as complete.

## Project metadata protocol/SDK handoff (candidate)

The additive contract defines `project.create.preview`,
`project.create.confirm`, `project.rename.preview`, and
`project.rename.confirm`. The original handoff covered protocol/SDK only; current
source also includes Node handlers, v36 storage and CLI projection, with evidence
in `services/node/src/application/built-cli-project.integration.test.ts` and the
owning metadata tests. This is not a new test result or completed Desktop claim.
Reconcile outstanding candidate acceptance before release; these human-only
operations remain gated. Schema registration is not authorization.

Exact inputs:

- Create preview: `commandId`, existing `containerId`, positive canonical
  `expectedContainerRevision`, `name` (existing Project trim/control/128-character
  rules; duplicate labels allowed).
- Rename preview: `commandId`, selected `containerId`, exact `projectId`, positive
  canonical Project `expectedRevision`, `name`.
- Each confirmation repeats its preview input plus `inputDigest` (`sha256:` plus
  64 lowercase hex digits) and the Node-issued 43-character URL-safe `proof`.
  Create accepts no caller-chosen Project ID.

Preview returns the normalized input, exact method, Node-derived `actorId`,
`issuedAt`, strictly later `expiresAt`, digest and proof. Create additionally
returns a Node-reserved `projectId`. Proof retention must bind the authenticated
actor, confirmation method, normalized input, command, exact reserved/existing
Project, selected container, revision and issue/expiry interval. Schemas check
syntax and relations only; they do not authenticate or verify cryptography.

Confirmations return `actorId`, `commandId`, `containerId`, `inputDigest`,
`delivery` (`new`/`duplicate`), the unchanged historical `Project` shape, and a
successful existing receipt. Create also returns `expectedContainerRevision`
and `containerRevision` (exactly expected + 1); Project starts at revision 1
with equal creation/update timestamps. Rename returns `expectedRevision` and
advances Project revision exactly once. Receipt actor, command, method, Project
target, aggregate revision and creation timestamp match the returned Project.
No confirmation returns a proof. The Project record itself gains no container,
repository, directory, execution state or readiness field.

### One Node writer

The owning implementation must extend the existing Project/storage owner, not
add a parallel backend. Metadata insertion used by `project.register` and these
operations must share one authoritative transactional Project insertion path. Registration keeps
its existing internally created container, Git validation, execution graph and
wire result; metadata creation calls the same Project insertion path with an
explicit existing container and creates **only** the Project row/membership.
Do not create repositories, checkouts, Execution Environments, filesystem paths,
Sessions or active-context selections as a side effect.

Create must atomically validate the selected container, compare-and-set its
revision, advance it once, insert the reserved Project and persist its receipt.
Rename must verify Project membership in the named container, compare-and-set
only the Project revision, and change only its label/revision/update timestamp.
It must not rename the parent, repositories, directories or Execution Environments.
Container revision is not a Project-name revision; existing paged reads bind
membership summaries through their own snapshot identity.

Both confirmations authenticate and reconcile the existing command receipt
before rejecting a consumed/expired proof. An exact command/binding retry returns
the original stored result, even after later renames; a changed binding fails.
Proof validation, expiry, replay, CAS, overflow, transaction rollback and bounded
private preview retention remain Node responsibilities. Reuse the accepted
container proof/journal idiom and structured `storage_conflict` /
`resource_not_found` errors, with independent authority review. Add explicit
routing before the existing Project/Workspace dispatcher fallback; keep exhaustive
consumers and their dispatcher regression tests aligned rather than adding
fabricated or duplicate handlers.

`container.show` already has required `limit` 1–100, optional opaque cursor and
optional `nextCursor`; 100 is a **page bound**, not a membership capacity. The
current Node reader queries `limit + 1`, scopes cursors to actor/method/container
and snapshot, and checks exact container existence. No total-Project capacity or
new pagination extension is introduced. Keep bounded read/replay semantics and
prove pages beyond 100 Projects plus cursor invalidation after insertion/rename.

Preserve all existing IDs, `project.register`, `session.create`, historical
Project/receipt/event payloads and Git identity. Metadata-only Projects can be
read through existing `project.show` with an empty repository list, but cannot
be called Session-ready. Repository-free execution requires a separately reviewed
Node-owned directory identity and authorization contract, migration/recovery tests,
and containment before a Project-scoped Session operation can use it. A missing
repository is never authorization to use an arbitrary or ambient working directory.

## Checkpoint policy

Commit and push coherent verified milestones to `main`. Preserve unrelated working-tree changes. Exclude runtime databases, credentials, private descriptors and generated build artifacts. Record blocked checks rather than weakening them to make a commit appear verified.
