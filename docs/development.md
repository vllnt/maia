# Development

Status: describes the current tooling (`package.json` scripts, `scripts/dev`,
`scripts/quality` and `.github/workflows/ci.yml`). Commands run from the
repository root.

## Setup

Install Node 24.19.0 (`.node-version`) and pnpm 11.20.0, then:

```sh
pnpm dev:setup    # frozen install, Desktop Rust toolchain, Git hooks
pnpm dev:doctor   # checks the toolchain, hooks, CLI shim and dev isolation
pnpm dev:cli      # optional: installs ~/.local/bin/maia for this checkout
```

## Daily loop

| Command              | What it does                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| `pnpm maia <args>`   | Runs this checkout's CLI and rebuilds it when its source is newer.                                 |
| `pnpm check:changed` | Fast gate: only the checks your changes since `origin/main` can affect. The pre-push hook runs it. |
| `pnpm check`         | Full gate: `check:quality` (format, policy, lint, typecheck, build) plus `pnpm test`.              |
| `pnpm build`         | Builds every package through the Turborepo cache.                                                  |

`pnpm check:changed` maps each changed file to its package, adds the packages
that depend on it, and runs lint, typecheck, build and test for those only.
Documentation changes run format and policy checks. A change outside the
packages (root configuration, `scripts/`, workflows, the lockfile) runs
everything. `--base <ref>` picks another base and `--dry-run` prints the plan.
Package tests get a throwaway `MAIA_HOME`, and Vitest runs a third of the CPU
cores' worth of workers (at least two, the CI setting).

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

## Dev deployment

- **Local:** `pnpm dev:node` in a dev worktree builds the Node (cached) and runs
  it in the foreground under the worktree's profile. Ctrl-C, or SIGTERM to the
  `pnpm dev:node` process, stops it.
- **Remote:** `pnpm dev:remote <ssh-host> [--dir <path>] [--dry-run]` sends the
  tracked files (`git ls-files`, working-tree content) to
  `<path>/releases/<time>-<commit>` on the host, checks for Node 24.19.0 and
  pnpm 11.20.0 there, installs the frozen lockfile, builds the Node and CLI,
  points `<path>/current` at the release and keeps three releases. It never
  starts or stops a Node; it prints the command to run one under a dev profile
  and its own `MAIA_HOME`.

## CI

```text
              quality: format, policy, lint, typecheck, build
    (finds the base, decides which jobs run, saves the Turborepo cache)
                                   │
   ┌──────────────┬────────────────┼───────────────┬─────────────────┐
 test: tooling  test: Node 1/2   client E2E      Linux process    macOS process
 + packages     and 2/2          (client         host (native     host (Node
 (any package)  (Node changed)   changed)        sources, CI)     changed)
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
the Playwright browsers right after installing them. Publishing is a separate
workflow; see [release](./release.md).

## Troubleshooting

- **`dev:doctor` fails "repository-local hooks path":** run `pnpm dev:setup`.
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
- **Tests and `MAIA_HOME`:** Turborepo passes `MAIA_HOME` to tasks, so
  `MAIA_HOME=$(mktemp -d) pnpm test` isolates package tests from `~/.maia`.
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
