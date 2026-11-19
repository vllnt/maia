# Git Hooks

`.githooks/` contains the small executable wrappers installed as this
repository's local Git hooks: `pre-commit`, `commit-msg` and `pre-push`. Each
wrapper resolves the worktree root, hands over to that worktree's own copy of
itself when `core.hooksPath` points at another checkout, and runs
`scripts/hooks/run.mjs` with its hook name; substantive validation belongs in
`scripts/` or root package scripts so hooks and CI share the same behavior.

Expected children are executable POSIX hook names, without generated state,
credentials, or user-global configuration. `pnpm install`, `pnpm dev:setup`
and `pnpm dev:worktree create` configure the repository-local relative
`core.hooksPath`, including linked worktrees.

Read a wrapper together with its delegated implementation under
[`scripts/hooks/`](../scripts/hooks/) or root `package.json`. Verify setup and
hook behavior with `pnpm dev:doctor` and `pnpm test:tooling`; run
`pnpm lint:documentation` to check this navigation README.

The [development guide](../docs/contributing/development.mdx) owns setup and hook behavior,
while [AGENTS.md](../AGENTS.md) owns non-bypass rules and
[documentation index](../AGENTS.md#documentation-map) routes canonical documentation.
