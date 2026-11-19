# Repository Tooling

`scripts/` owns deterministic local and CI tooling for developing, building,
verifying, and measuring Maia. These programs may inspect repository inputs and
run bounded subprocesses, but they are not product runtime code or an alternate
source of product authority.

Expected children are purpose-specific: `dev/` for setup and diagnosis,
`build/` for artifact construction, `benchmarks/` for evidence, `metrics/` for
the continuous measurement behind `pnpm metrics` (one scope per folder; a
scope that other scopes import has an export-only `index.mjs`), `quality/` for policy gates, `hooks/` for
hook implementations, and `lib/` for narrowly shared tooling support. Tests remain beside the script as `*.test.mjs`; avoid generic
catch-all modules or unbounded filesystem traversal.

Navigate with `rg --files scripts` and start from the owning script and its
colocated tests. From the repository root, verify this tree with
`pnpm test:tooling`, `pnpm typecheck:tooling`, and
`pnpm exec eslint scripts --max-warnings 0`; `pnpm lint:documentation` checks
its required navigation coverage, that each count a document states about a
registry matches the code, that no link points at the old site roadmap, and
that every `ROADMAP.md` slice row is a full definition of done.

The [development guide](../docs/contributing/development.mdx) owns contributor commands,
[repository rules](../AGENTS.md) own engineering gates, and the
[documentation index](../AGENTS.md#documentation-map) routes to canonical product sources.
