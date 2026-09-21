# Operator-local presentation candidate

Task 60's first bounded contract adds `presentation.catalog.show` and
`presentation.workspace-directory.show`. The operator-local directory is wired
through SDK, Node, CLI, client-core and an authored client renderer. This does not
establish user/device authority, release qualification or full R9a acceptance.

The catalog request is exactly `{}`. The directory request contains the exact
`catalogVersion: "maia.presentation.directory/v1"` and the catalog's exact
`catalogDigest`, a protocol `viewId`, integer
`generation` from 0 through 2,147,483,647, and the existing `container.list` page
parameters (limit 1–100 and optional opaque cursor). These identities correlate
client delivery; they do not authenticate a user or grant resource access.

This version is the only supported component profile. The digest is SHA-256 of
the catalog response's ordered `actions`, `authority`, `catalogVersion`,
`components`, `method` and `releaseQualified` fields, serialized as compact JSON.
It identifies that static manifest, not renderer code or an authorization proof.
A component-contract change requires a version change. Missing or mismatched
version/digest is rejected, not silently downgraded.

The result separates the existing container resource page from a flat renderer
specification. `WorkspaceDirectory` has empty props and ordered children;
`WorkspaceReference` contains an exact container ID and revision, never its name,
status, authority, URL, proof or SDK method. The graph has one root, at most 100
leaf references, no orphans, cycles or duplicate references, and exact ordered
resource correspondence. The complete result is bounded to 128 KiB. Excess fields,
unknown versions/types, expressions, state, actions, visibility and repetition
fail closed. Failures do not substitute an invented empty directory.

The Node candidate requires the already authenticated operator context and rejects
any Invocation attachment before identity or data access. It composes the existing
container reader, not a new store. It preserves the existing Node instance ID;
there is no new epoch, home Session, policy revision or principal registration.
Both methods are human-only, non-receipted reads. Existing wire payloads remain
unchanged; no compatibility dashboard or data migration is introduced.

The ordinary control dispatcher routes both operations before Invocation identity
or data access. SDK response checks capture the original validated request rather
than retaining caller-mutable correlation fields. CLI source exposes
`presentation catalog` and `presentation directory --input-stdin` through public
SDK methods; source fixtures cover strict admission and unchanged result data.

A disposable real built Node/CLI fixture covers catalog negotiation, empty and
populated pages, cursor delivery, bad digest and credential rejection, and cleanup.
This does not qualify the renderer or another principal/client profile.

The client-core Effect view owns bounded reads, cancellation, generation/revision
fencing and disposal. The client renderer admits only the two authored components,
with no standard registry or generated actions. Regression tests cover revocation
during loading and late render-fault callbacks from disposed mounts. Exported
Chromium/WebKit journeys and a bounded agent-operated native directory journey
have passed; native evidence is not human input or broader release qualification.

Publication must be checked against a coherent isolated tree;
dirty-worktree evidence alone is not clean-checkout acceptance. Snapshot paging is
not a patch stream, a multi-user authorization contract or a performance-isolation
claim.
