# Equivalent-inventory fixture

> **Status:** P0 populate/teardown helper plus the executed `--execute`
> preflight contract. This directory does not contain repositories,
> secrets, or a populated ADE. `manifest.example.json` is fake ids only.

The equivalent-token attach slice (`equivalent-ade-attach/v1`) may compare
Maia and Orca on a disposable inventory of **exactly three** registered git
projects. That fixture is not the operator's live ADE, not the 12-project /
54-worktree host dump, and not a sealed G2 or F1 artifact.

`--execute` **consumes** a fixture manifest. It does not create
repositories, call `maia project register`, or call `orca repo add`.

## What this fixture is

- Three independent git repositories created outside `~/.maia/`, outside
  the user's everyday Orca project tree, and outside this Maia checkout.
- The same three source identities registered to an isolated Maia desktop
  profile and to a throwaway Orca project set.
- No icons, badge colors, hooks, or extra attachments are required on the
  Maia side. Orca surplus fields stay declared differences; they are not
  stripped from Layer A.

## Manifest schema

`--execute` requires `--fixture <path-to-manifest.json>`. Absence is
`fixture_required` and writes no samples. Schema
`maia.benchmark/equivalent-token-fixture-v1`, excess properties rejected.

Required shape:

- `id`, `projectCount: 3`, and `projects` of length 3 in stable order.
- Each project: `name`, absolute `gitPath`, `maiaProjectId`,
  `orcaProjectId`, `orcaRepoId`.
- `show.maiaProjectId` equals `projects[0].maiaProjectId`.
- `show.orcaRepoSelector` equals `id:<projects[0].orcaRepoId>`.
- `maia.profile` is `default`. Optional absolute
  `maia.runtimeRootOverride` is passed only to Maia children as
  `MAIA_CLI_TEST_MODE=1` and `MAIA_CLI_TEST_RUNTIME_ROOT`.
- `orca.environment` is `null` or a saved throwaway environment selector.
  It is never a pairing code.

Each `gitPath` must `lstat` as a directory. A symlink leaf is
`fixture_invalid`. Missing `git rev-parse HEAD` is
`fixture_git_identity_unavailable`.

See [manifest.example.json](./manifest.example.json) for fake ids.

## Preflight (untimed, fail-closed)

Before any warmup the runner:

1. Pins Node `v24.22.1` and the built CLI/node JS artifacts.
2. Digests `{ id, projectCount, projects, show, maia, orca }` plus each
   git path kind and HEAD.
3. Probes already-running `maia status --json` and `orca status --json`.
   It does not start, stop, or adopt either plane.
4. Requires Orca `runtime.reachable === true`, `state === "ready"`, and
   `appVersion === 1.4.182`.
5. Lists `maia project list --limit 3 --json` and `orca project list --json`.
   Both pages must contain exactly three ids matching the manifest set.
   Layer B must be complete. The operator 12-project ADE fails here.

## What this fixture is not

- The user's existing Orca projects, worktrees, terminals, or runs.
- A reason to run `orca open`, `worktree create`, or `automations` mutate.
- A reason for the comparison runner to spawn or stop `maia-node` or Orca.
- Input to `pnpm check`, G2 soak, or a 25% release claim.

## Populate / teardown helper (P0)

The standalone helper is
`scripts/benchmarks/equivalent-token-fixture.mjs`. It produces the
manifest `--execute` consumes. It does not run the 30-sample loop, start
or stop either plane, write `~/.maia`, `~/Orca`, `~/.orca`, this
checkout, or G2/F1 evidence, or claim a win.

```text
node scripts/benchmarks/equivalent-token-fixture.mjs populate --prefix /tmp/maia-equivalent-inventory-…
node scripts/benchmarks/equivalent-token-fixture.mjs verify --prefix /tmp/maia-equivalent-inventory-…
node scripts/benchmarks/equivalent-token-fixture.mjs teardown --prefix /tmp/maia-equivalent-inventory-…
```

`populate` creates exactly three isolated git repositories under
`$prefix/repos/{alpha,beta,gamma}`, a crash-safe journal, and a stub
manifest with `prj_unimported_*` / `orca_unimported_*` /
`repo_unimported_*` ids. `--execute` against that stub fails preflight
identity until a later approved import rewrites the captured ids.

`import` is implemented against an injected spawn seam for tests. A live
import still requires an already-running isolated `maia-node`, a
throwaway `--orca-environment`, and `--i-accept-isolated-import`. The
helper never calls `orca open`, `orca serve`, `orca environment add`,
or `maia-node`. `maia project remove` and `orca repo rm` are not
implemented; teardown deletes only helper-owned git trees and records
`planeResidue.orcaRegistrations = unsupported_no_repo_rm`.

## Verification

```text
node --test scripts/benchmarks/equivalent-token-performance.test.mjs
node --test scripts/benchmarks/equivalent-token-fixture.test.mjs
node scripts/benchmarks/equivalent-token-performance.mjs --dry-run
```

Do not claim a token, latency, or resource win from this document.
