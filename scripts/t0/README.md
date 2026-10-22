# T0 evidence manifest

> Status: source-implemented candidate. Diagnostic dry-run harness only.
> Not release-qualified. `winClaim` is always false.

## Purpose

Record the ROADMAP-required T0 evidence identity as one versioned JSON
document: commit and dirty-tree digest, packed tarball and standalone
digests, Node 24.22.1 and adapter rows, host/reference image, capability
matrix, command and entity IDs, timestamps, numeric limits, raw-output
references, cleanup, and outcome.

## Ownership

This directory owns the read-only T0 collector. It does not own product
protocol, CLI, node, CI registration, or equivalent-token measurement.

## Public surface

```text
node scripts/t0/evidence-manifest.mjs
node scripts/t0/evidence-manifest.mjs --dry-run
node scripts/t0/evidence-manifest.mjs --reference-class local-unqualified
node scripts/t0/package-inventory.mjs
node scripts/t0/package-inventory.mjs --dry-run
```

Schema versions: `maia.t0/evidence-manifest-v1` and
`maia.t0/package-inventory-v1`.

The collector inspects existing files and `git` status only. It emits one
compact JSON object to stdout inside 16 KiB. It writes no profile, fixture,
or product state. The CLI refuses to collect unless the executing runtime
is exactly Node `v24.22.1`; tests may inject `nodeRuntime`. Every git
porcelain path is validated as a normalized relative path contained under
the inspect root before `lstat` or hashing. Absolute, traversal, NUL,
control, UNC, and every Windows drive-qualified form — including
drive-relative `C:foo` — are rejected on every platform. Before a regular
dirty file is opened, each path component is `lstat`ed: missing entries
stay `deleted`, a leaf symlink stays `symlink`, and any intermediate
symlink is rejected. The leaf is then opened with `O_NOFOLLOW` and both
`realpath(leaf)` and `realpath(inspect-root)` must stay contained. The
opened descriptor is `fstat`ed before and after a bounded `readSync` of
at most the proven size plus one byte and never more than the declared
limit plus one byte. Same-inode growth, type/identity change, and
containment drift fail closed; oversize is reported without allocating
the grown file. Artifact observation and package-manifest reads use the
same helper with their own byte bounds.

Read-only git identity collection uses an allowlisted environment, isolates
global/system config, and forces `-c core.fsmonitor=false`,
`core.hooksPath=/dev/null`, `core.untrackedCache=false`,
`core.useBuiltinFSMonitor=false`, and `credential.helper=`. Repo-local
fsmonitor helpers and hooks cannot run during `rev-parse` / `status`.

Node 24 has no portable `openat(O_NOFOLLOW)` walk. A concurrent
directory/symlink swap can cause outside bytes to be opened and then
discarded; those bytes never enter the digest. That TOCTOU is documented,
not claimed closed.

The inspect-root `~/.maia` guard is bound to the process profile, not every
directory whose basename is `.maia`. Project `.maia/` overlays and a
checkout folder named `.maia` remain inspectable so a dirty-tree digest can
include legitimate repository files.

## Fail-closed reasons

Missing evidence is classified, never replaced with zeros:

- `artifact_missing`
- `maia_node_unavailable`
- `fixture_required`
- `network_isolation_unproven`

Package-inventory classified reasons:

- `version_not_release`
- `publish_metadata_invalid`
- `identity_drift`
- `forbidden_entry`
- `pack_unproven`
- `intended_identity_present`

This collector never starts `maia-node`, never calls a model, never builds
sealed dist, never creates `~/.maia` or repositories, and never executes a
benchmark, publish, deploy, plugin, or Pi path. `--execute`, `--out`, and
`--fixture` are rejected.

The package-inventory diagnostic inventories the exact five current public T0
package identities from the accepted evidence manifest. It distinguishes the
intended uncreated `@maiaos/pi-managed-sdk` identity and does not treat that
name as a seventh current artifact. It reads manifests through the same
bounded opened-file helper as artifact observation, decodes untrusted
`package.json` through an Effect Schema compact projection, and runs
`npm --version` with cwd pinned to the isolated npm-home while `npm pack
--dry-run --json --ignore-scripts` necessarily uses the inspected package
directory, with the same isolated HOME, cache, config, and env plus those
dry-run and no-scripts bounds. Packed gzip bytes are toolchain-sensitive
observations, never an equality identity. The current workspace tree now has
publishable source metadata and bounded file allowlists, but still fail-closes:
versions are not `0.1.0`, and npm's dry-run observes source `workspace:*`
references rather than pnpm's publish-time rewritten manifest. Exact pnpm
11.20.0 tarballs, their transformed manifests, executable helper mode,
integrity/provenance, and clean installation require the separate release
evidence path. `winClaim` stays false.

## Development

```text
node --test scripts/t0/evidence-manifest.test.mjs
node --test scripts/t0/package-inventory.test.mjs
```

Use Node `24.22.1`. The CLI fail-closes before collection on any other
runtime. Root `package.json` and CI are intentionally not registered in
this slice.

## Limits

Dry-run cannot close US-01A or any T0 story. A fail-closed manifest is
diagnostic evidence that required artifacts, an isolated fixture, a live
node, and network isolation were not proven.
