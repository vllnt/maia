# Contributing to Maia

## Outside contributions are closed for now

Maia does not take outside issues or pull requests yet. The repository
limits issues, comments and pull requests to its collaborators, and only the
maintainer contributes. You can still read, fork and run the code under its
[licence](./LICENSE).

To report a vulnerability, do not open an issue: use the private report form
(the **Security** tab, **Report a vulnerability**) as
[`SECURITY.md`](./SECURITY.md) describes.

The rest of this guide is how the maintainer, and later every contributor,
works. Read [`AGENTS.md`](./AGENTS.md) first: it holds the rules for every
change. Everyone who takes part follows the
[code of conduct](./CODE_OF_CONDUCT.md). Issues start from the
[issue forms](./.github/ISSUE_TEMPLATE) and pull requests from the
[pull request template](./.github/pull_request_template.md).

## Set up

You need Node.js 24.22.1 and pnpm 11.20.0. Then:

```sh
pnpm dev:setup    # frozen install, toolchain, Git hooks
pnpm dev:doctor   # checks the toolchain, hooks and dev isolation
```

The [development guide](./docs/contributing/development.mdx) covers the daily loop, local
gates and CI.

## Work in a worktree

Create one worktree per change. Each gets its own branch, Maia profile,
`MAIA_HOME` and port block:

```sh
pnpm dev:worktree create <name>
pnpm dev:clean    # removes the worktrees whose work landed
```

## Check your change

```sh
pnpm check:changed --quick   # what the pre-push hook runs: no build, no test
pnpm check:changed           # the local gate: also lint, typecheck, build, test
```

CI runs the full suite.

## Commits and pull requests

- Use Conventional Commits and keep each commit atomic.
- Sign every commit, and author it with your GitHub noreply address
  (`<id>+<login>@users.noreply.github.com`, set with `git config user.email`).
  The repository refuses unsigned commits, and CI fails a commit whose
  author, committer or `Co-authored-by` trailer has any other address: every
  commit a pull request pushes stays public, even after the squash merge.
- Never commit to `main`. Open a pull request; pull requests are squash-merged
  and `main` keeps a linear history.
- The pull request title becomes the commit subject on `main`, and the
  description becomes its message: wrap it at 72 columns and use lists rather than tables.
- Add history as new commits. Do not amend, rebase or force-push a shared branch.
- Never commit secrets, tokens, personal data, private hostnames or addresses,
  raw voice recordings or runtime databases.

## Documentation

Public documentation is authored as MDX in [`docs/`](./docs/index.mdx) and
imported by the [Maia site](https://maia-os.vllnt.com/en/docs) per release tag;
`CHANGELOG.md` sits at the root (D-242). When your change needs new or changed
user-facing text, update the page in `docs/` in the same pull request. Put a
decision that outlives the task under `### Decision` in the pull request body.
The roadmap is [`ROADMAP.md`](./ROADMAP.md), one file per row under
[`roadmap/`](./roadmap): a pull request that changes a slice's status updates
its row file in the same pull request.
Developer rules are pages under `docs/contributing/`: [development](./docs/contributing/development.mdx),
[testing](./docs/contributing/testing.mdx), [Effect](./docs/contributing/effect.mdx),
[source organization](./docs/contributing/source-organization.mdx) and
[benchmarks](./docs/contributing/benchmarks.mdx).

## Security

Report vulnerabilities privately as described in [`SECURITY.md`](./SECURITY.md),
never in a public issue.
