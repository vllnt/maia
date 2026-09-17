# Workspace hierarchy delivery

Status: approved product direction; implementation in progress. This is not a release claim.

## User experience

Workspace → Projects → Sessions, with readable names and Maia Agent as the only agent. A Project may eventually have no Git repository. Technical identifiers belong in optional details, not ordinary navigation. Voice, Automations, other agent drivers, archive/delete and moving Projects between Workspaces are outside this delivery slice.

## Preserve existing execution identity

The existing execution `Workspace` is a Project-owned checkout environment. Its `workspace_*` identity is referenced by sessions, receipts, events and other runtime records. It must not become the new user-facing container through an in-place rename or ID rewrite.

Add a separate aggregate with wire name `container` and identity `container_*`; Desktop calls it **Workspace**. Existing `workspace.*` operations retain their execution meaning. Browsing containers does not invoke `workspace.select` or retarget running sessions.

## First bounded slice

Add six protocol operations, typed SDK bindings, Node handlers, then CLI commands:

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

Preserve existing Project, repository, checkout, execution Workspace and session IDs. Preserve historical receipt/event payloads and Git filesystem identities. Do not rebuild execution tables or change runtime kinds in this slice.

Implement the Project-to-container relationship using a SQLite-safe additive constraint pattern. Prove unresolved or malformed historical identities fail closed and roll the migration back. Do not assume a table rebuild or foreign-key disabling is harmless.

Tests use disposable real SQLite databases: empty initialization, populated upgrade, identity/payload preservation, rollback, checksum mismatch, compatible registration, proof expiry/mismatch, conflicting command reuse, replay, stale rename and cancelled preview.

No live profile database migration occurs until these tests and independent review pass and an explicit backup/recovery procedure is prepared.

## Subsequent slices

1. Create and rename Projects within selected containers, keeping one authoritative writer.
2. Support repository-free Projects through a separately reviewed Node-owned directory identity and execution-authority contract. A missing Git repository must not mean skipping working-directory authorization or weakening containment.
3. Create and find Project-scoped Maia Agent sessions; preserve old session bindings and truthful start readiness. Creation is not proof that activation succeeded.
4. Deliver simple shared-client navigation and explicit create/rename flows after CLI-first real-boundary verification. Expand the Desktop transport allowlist only with tests and authority review.

The first slice alone does not provide Project insertion into user-created empty containers or the complete Desktop hierarchy. Those remain explicit follow-up work, not hidden disabled features presented as complete.

## Checkpoint policy

Commit and push coherent verified milestones to `main`. Preserve unrelated working-tree changes. Exclude runtime databases, credentials, private descriptors and generated build artifacts. Record blocked checks rather than weakening them to make a commit appear verified.
