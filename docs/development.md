# Development

Status: describes the current tooling (`package.json` scripts, `scripts/dev`,
`scripts/quality` and `.github/workflows/ci.yml`). Commands run from the
repository root.

## Setup

Install Node 24.22.1 (`.node-version`) and pnpm 11.20.0, then:

```sh
pnpm dev:setup    # frozen install, Desktop Rust toolchain, Git hooks
pnpm dev:doctor   # checks the toolchain, hooks, CLI shim and dev isolation
pnpm dev:cli      # optional: installs ~/.local/bin/maia for this checkout
```

The install pins TypeScript 7.0.2 as every package's `tsc`, and the
TypeScript 6 API as `typescript` (CLI `tsc6`) for ESLint, Expo, Next.js and
repository scripts ([D-063](./decisions.md#d-063)).

## Daily loop

| Command                | What it does                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `pnpm maia <args>`     | Runs this checkout's CLI and rebuilds it when its source is newer.                                                       |
| `pnpm check:changed`   | Fast gate: only the checks your changes since `origin/main` can affect, tests included.                                  |
| `pnpm check:quality`   | Format, policy, lint, typecheck, build, through the Turborepo cache. The pre-push hook runs it.                          |
| `pnpm check`           | Full gate: `check:quality` plus `pnpm test`.                                                                             |
| `pnpm build`           | Builds every package through the Turborepo cache.                                                                        |
| `pnpm metrics:compare` | Size, health and startup of your change against its base, on this machine ([measure performance](#measure-performance)). |

`pnpm check:changed` maps each changed file to its package, adds the packages
that depend on it, and runs lint, typecheck, build and test for those only.
Documentation changes run format and policy checks. A change outside the
packages (root configuration, `scripts/`, workflows, the lockfile) runs
everything. `--base <ref>` picks another base and `--dry-run` prints the plan.
Package tests get a throwaway `MAIA_HOME`, and Vitest runs a third of the CPU
cores' worth of workers (at least two, the CI setting).

## Git hooks

`pnpm install` (its `prepare` script), `pnpm dev:setup` and
`pnpm dev:worktree create` set this clone's `core.hooksPath` to `.githooks/`,
so every linked worktree of the clone uses its own hooks. They change the
clone's local Git configuration, never the global one. Some tools that
create worktrees (Claude Code's agent worktrees among them) rewrite a
relative hooks path as an absolute one into the main checkout, which pins
every worktree to that checkout's copy. Three things undo it: each
`.githooks` shim hands over to the running worktree's own hook when it is
not that hook; `pnpm install` replaces an absolute path to any `.githooks`
below the clone's root or in one of its worktrees and keeps any other path
you set yourself (`pnpm dev:setup` replaces it); and `pnpm dev:doctor`
reports hooks that are off, pinned or foreign, with the fix. A pinned
directory that predates the hand-over (for example a bare clone's leftover
`.githooks`) still runs its old shims; copy the current ones into it.

| Hook         | What it checks                                                                                                                                                                    | Measured time                                                                               |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `pre-commit` | Staged files only: a guard against token-shaped secrets in added lines and files over 1 MiB, the lint policy (English only included), Prettier, and ESLint on the files CI lints. | 0.2 s docs, 1.6 s a script, 2–3.5 s a package source file, 0.8 s once ESLint's cache has it |
| `commit-msg` | A Conventional Commits subject, `type(scope)!: summary`, in English. Git's merge, revert and `fixup!` subjects pass.                                                              | under 0.1 s                                                                                 |
| `pre-push`   | `pnpm check:quality`; tests stay in CI and `pnpm check:changed`. A push of deletions or tags skips it.                                                                            | 20 s when the Turborepo cache has every package, 85 s with none                             |

- **Prettier** checks what is staged and never rewrites files: rewriting and
  re-staging would also stage the hunks you left out with `git add -p`. A
  failure prints the command to run: `prettier --write` then `git add`, or
  `git add -p` for a partially staged file.
- **Merges:** while a merge concludes, the hook checks the files that differ
  from both parents, not everything the merged branch brought in.
- **ESLint** lints fully staged files through a content cache in
  `.cache/eslint/` (an unchanged file is not linted again) and partially
  staged files from the index. Typed rules need the workspace packages a file
  imports to be built, so before `pnpm build` the hook skips those files with
  a note; pre-push and CI lint them.
- **pre-push** checks the working tree, not only the pushed commits, so
  uncommitted files take part, as in `pnpm check:quality`.
- **Output** is one line on success, with the time of any step over a second,
  and each problem with its fix on failure.

To skip the hooks once, use `git commit --no-verify` or `git push --no-verify`;
`MAIA_SKIP_HOOKS=1` skips every hook for one command, for example
`MAIA_SKIP_HOOKS=1 git rebase main`. CI runs every pre-commit and pre-push
check again; only the hook checks commit messages.

## Parallel worktrees

One command gives a person or an agent an isolated checkout:

```sh
pnpm dev:worktree create fix-login            # from HEAD; --base, --branch, --path
cd ../maiaos-worktrees/fix-login
pnpm dev:node                                 # build and run this worktree's Node
pnpm maia status                              # in another terminal: reaches that Node
pnpm dev:worktree list                        # every dev worktree and its Node state
pnpm dev:worktree remove fix-login            # from outside the worktree
```

Each dev worktree has:

- its own branch (`wt/<name>` unless `--branch` names one);
- dependencies cloned from the shared pnpm store, or copied where the
  filesystem cannot clone (an offline install, online only when the store
  lacks a package);
- a Turborepo cache shared with the other dev worktrees through
  `.cache/turbo`, a link to `~/Library/Caches/maia-os/turbo` on macOS or
  `$XDG_CACHE_HOME/maia-os/turbo` (`MAIA_DEV_TURBO_CACHE` overrides it);
- its own Maia profile `dev-<name>-<random>` and its own `MAIA_HOME` at
  `.cache/dev/maia-home`. The record sits in the worktree's Git metadata
  (`.git/worktrees/<id>/maia-dev-isolation.json`), so `git clean -fdx` keeps
  it. `pnpm maia` and `pnpm dev:node` apply both, so the worktree never reads
  or writes your real `~/.maia` or reaches your default-profile Node. Run
  `pnpm maia login` there if the worktree needs accounts. `--base` must
  include this tooling.

The profile gives the Node its own runtime directory and database. Its HTTP
API listens on an ephemeral loopback port, and the client E2E and Desktop dev
servers derive their ports from the worktree path, so worktrees do not
collide. The worktree's `MAIA_HOME` is a disposable development home, like
the temporary one tests use, not a second user home: yours stays `~/.maia`.

`remove` refuses while the worktree's Node runs, while its lock remains (pass
`--force` after a crash), or while it has uncommitted changes (`--force`
discards them). It deletes the worktree and the profile's Node data (today in
the OS state directory under the profile hash; see
[one home](./release.md#one-home-maia)). It keeps the branch.

The main checkout keeps its own `.cache/turbo`. To share the cache with your
dev worktrees, replace that directory with a link to the shared one.

Agents building the roadmap in parallel follow the unit-of-work, lane and
shared-file rules in [Maia builds Maia](./self-hosting.md#working-in-parallel).

## Dev deployment

- **Local:** `pnpm dev:node` in a dev worktree builds the Node (cached) and runs
  it in the foreground under the worktree's profile. Ctrl-C, or SIGTERM to the
  `pnpm dev:node` process, stops it.
- **Remote:** `pnpm dev:remote <ssh-host> [--dir <path>] [--dry-run]` sends the
  tracked files (`git ls-files`, working-tree content) to
  `<path>/releases/<time>-<commit>` on the host, checks for Node 24.22.1 and
  pnpm 11.20.0 there, installs the frozen lockfile, builds the Node and CLI,
  points `<path>/current` at the release and keeps three releases. It never
  starts or stops a Node; it prints the command to run one under a dev profile
  and its own `MAIA_HOME`.

## Measure performance

```sh
pnpm metrics                                # size, health and CLI startup of this checkout
pnpm metrics:compare                        # this checkout against its merge base with origin/main
pnpm metrics:compare --base origin/main~3   # against any ref, built in a temporary worktree
pnpm metrics --suite node,observation       # the existing Node benchmarks (minutes)
```

`pnpm metrics` writes `.artifacts/metrics/<sha>.json` and prints each value
with its owner. `pnpm metrics:compare` measures both trees on this machine,
alternating them for wall time, and prints the change, a 95% confidence
interval and a verdict per metric; it exits 1 when a metric fails its policy.
Wall time on a loaded machine is noisy, so compare it this way only. The
catalog, thresholds, CI job and how to accept a regression with a
`Metrics-Accepted:` commit trailer are in [benchmarks](./benchmarks.md).

## CI

```text
              quality: format, policy, lint, typecheck, build
    (finds the base, decides which jobs run, saves the Turborepo cache)
                                   │
   ┌─────────────┬───────────────┬─┴────────────┬───────────────┬───────────────┐
 test: tooling  test: Node      client E2E     Linux process   macOS process   metrics
 + packages     1/2 and 2/2     (client        host (native    host (Node      (push to main,
 (any package)  (Node changed)  changed)       sources, CI)    changed)        any package)
```

Each job runs only when the change can affect it.
`scripts/quality/change-scope.mjs` decides once, in the quality job, and logs
the reason; a skipped job shows as skipped. The change is the diff from a
base:

- **Pull request:** the merge commit's first parent, so the diff is the pull
  request.
- **Push to main:** the newest commit whose CI run passed, read from the
  Actions API. A cancelled or failed push's changes stay in scope until a run
  passes. Without such a commit in the last 100, or if it is not an ancestor,
  everything runs.

A path inside a package selects that package, its dependents, and any package
whose task declares the path as a `$TURBO_ROOT$` input in `turbo.json`. Any
other path except `docs/` and root Markdown selects every package. A
documentation-only change runs the quality job alone; format and the lint and
documentation policies always run. Jobs restore the pnpm store and the
Turborepo cache, so unchanged packages are cache hits, and the E2E job saves
the Playwright browsers right after installing them. The metrics job compares
each push with the last passing push's snapshot and fails on an exact metric
past its policy ([benchmarks](./benchmarks.md)). Publishing is a separate
workflow; see [release](./release.md).

## Agent gates (planned)

The [DX track](../ROADMAP.md#dx--agent-developer-experience-and-ci-gates)
gives an agent the same loop a person uses, with output it can parse. It adds
no package: Node built-ins, Git, GitHub-native features and the tools above.

```sh
pnpm verify --plan          # what runs for this change, and why (JSON)
pnpm verify                 # run it; findings as NDJSON, exit code is the verdict
pnpm verify --base origin/main --report .artifacts/verify.ndjson
```

One record per finding, the same in a terminal, a hook and CI (where it
becomes an annotation):

```json
{
  "gate": "lint",
  "rule": "maia-effect/no-promise",
  "file": "services/node/src/x.ts",
  "line": 42,
  "severity": "error",
  "message": "…",
  "fix": "…"
}
```

- **Selection.** Turborepo's affected packages plus the existing change
  scope; a root or `scripts/` change still runs everything.
- **Time.** Each check has a hang timeout that fails. M0 records
  `dx.verify.s`, the hook times and CI wall time as trends that warn; a
  blocking timing budget needs a reference machine
  ([benchmarks](./benchmarks.md)).
- **Tests.** No automatic retries. A flaky test goes into the quarantine
  file with its issue and an expiry; an expired entry fails the gate. A bug
  fix carries a test that fails without it.
- **Security in CI.** The staged secret guard and blob-size cap rerun over
  the pull request; `pnpm audit` fails on high and critical advisories
  without a recorded exception; the lint policy keeps workflows at no
  default token permissions and SHA-pinned actions, with no
  `pull_request_target`.
- **Evidence.** The pull request template asks for the unit ID, the
  commands run and their results, metric deltas and AI disclosure; a check
  reads the body.
- **Merging.** The owner's own sessions commit straight to `main` behind the
  pre-push gate; worker units land through pull requests with one aggregate
  required check (D-125). A red main branch is reverted first, bisected, then
  re-landed with a regression test.

Approved (D-126): zizmor for workflow files and cargo-deny for the Desktop's
Rust crates, pinned and CI-only, and GitHub Secret Protection's push
protection. Code scanning and dependency review are not used.

Prior art: Kubernetes' `make verify` and zero-flake policy, Rust's revert
and performance triage rules, Node.js's benchmark comparison, Turborepo's
`--affected` and `--dry=json`, and GitHub's merge queue and Actions
hardening guide.

## Troubleshooting

- **`dev:doctor` fails "repository-local hooks path":** run `pnpm dev:setup`.
- **A hook says the dependencies are not installed, or a Git client cannot
  find `node`:** run `pnpm dev:setup`; the hooks run `node` from the `PATH`
  that Git sees, so a desktop Git client needs Node on its `PATH`.
- **`dev:worktree create` cannot install offline:** it retries online; a lockfile
  change needs network access once.
- **`dev:worktree remove` reports a remaining lock:** the dev Node crashed or is
  starting; stop it, or pass `--force`.
- **A dev worktree's directory was deleted by hand:** run `git worktree prune`.
  Its Node data stays in the OS state directory under the profile hash.
- **`check:changed` cannot find `origin/main`:** it checks everything; pass
  `--base <ref>` to narrow it.
- **A check you expected did not run in `check:changed`:** run it with
  `--dry-run` to see the scope, add the missing input to `turbo.json`, or run
  `pnpm check`.
- **Tests, `MAIA_HOME` and Git hooks:** every `node:test` suite
  (`pnpm test:tooling` and the package test scripts) preloads
  `scripts/lib/test-environment.mjs`. It drops every `GIT_*` variable, which
  a hook exports (`GIT_DIR`, `GIT_INDEX_FILE`), so tests act on their own
  fixture repositories, and points `MAIA_HOME` at a throwaway directory. A
  bare `node --test` of one file skips it. The Vitest suites (Node,
  protocol) do not preload it yet; Turborepo passes `MAIA_HOME` to them, so
  `MAIA_HOME=$(mktemp -d) pnpm test` isolates them from `~/.maia`. Tests run
  Git only through `runIsolatedGit` or `initializeFixtureRepository`
  (`scripts/lib/process.mjs`); `pnpm lint:policy` rejects other Git spawns.
- **Linux Desktop builds:** install the `webkit2gtk-4.1` and `openssl`
  development packages.
- **Pi RPC tests fail with `invalid_request` on Linux:** the checkout's
  `node_modules` predates `packageImportMethod: clone-or-copy` and still holds
  hard links to the pnpm store, which the Node refuses for the bundled Pi.
  `pnpm install` keeps an existing tree, so delete every `node_modules`
  directory and install again once.
- **Shared cache and the site:** package outputs hold no absolute paths. The
  site's Next.js standalone files do, so build the site with `--force` before
  deploying it from a worktree.
