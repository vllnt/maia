# Contributing to Maia

Read [`AGENTS.md`](./AGENTS.md) first: it holds the rules for every change.

## Set up

You need Node.js 24.22.1 and pnpm 11.20.0. Then:

```sh
pnpm dev:setup    # frozen install, toolchain, Git hooks
pnpm dev:doctor   # checks the toolchain, hooks and dev isolation
```

The [development guide](./docs/development.md) covers the daily loop, local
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
pnpm check:changed   # the checks your change can affect; the pre-push gate
```

CI runs the full suite.

## Commits and pull requests

- Use Conventional Commits and keep each commit atomic.
- Never commit to `main`. Open a pull request; pull requests are squash-merged.
- Add history as new commits. Do not amend, rebase or force-push a shared branch.
- Never commit secrets, tokens, raw voice recordings or runtime databases.

## Documentation

Public documentation and the changelog live on the
[Maia site](https://maia-os.vllnt.com/en/docs), not in this repository. When
your change needs new or changed user-facing text, put it in the pull request
body under `## Docs for the site import`, as the Markdown it would be. Put a
decision that outlives the task under `### Decision`, a subsection of that
heading. The roadmap is [`ROADMAP.md`](./ROADMAP.md): a pull request that
changes a slice's status updates it in the same pull request.
Developer rules stay here: [development](./docs/development.md),
[testing](./docs/testing.md), [Effect](./docs/effect.md),
[source organization](./docs/source-organization.md) and
[benchmarks](./docs/benchmarks.md).

## Security

Report vulnerabilities as described in [`SECURITY.md`](./SECURITY.md), not in
a public issue.
