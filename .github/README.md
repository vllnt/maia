# GitHub Automation

`.github/` owns repository-hosted GitHub configuration. Its executable surface
is `workflows/*.yml` and the local actions in `actions/`:
`actions/install-pnpm` installs the pinned pnpm for every CI job and tries once
more when the first attempt fails, `actions/unknown-scope` says when the scope
job did not succeed, and `actions/node-write-access` removes group and other
write access from the Node.js installation right after every
`actions/setup-node` step. A local action lives in a focused child with an `action.yml` and must
not hide product policy or credentials.

Workflows orchestrate repository commands instead of reimplementing their
logic. They use least-privilege permissions, immutable third-party action and
container references, bounded timeouts, and explicit artifact retention. CI is
evidence for the exact commit and runner it executes, not a release claim.

The CI quality job saves the Turborepo cache for the next run. Package tests
(sharded: tooling and most packages, the web suite, then the Node tests in
four shards) and
client renderer E2E retain their separate status checks. They do not wait for
the quality job: they restore the newest cache and build what they need, and
only the quality job saves it, so no two jobs race to write one entry. CI cache
entries are never release artifacts. Every run checks the packages its change
can affect, as `scripts/quality/change-scope.mjs` decides in the scope job: a
pull request against its base branch, a push to main against the last commit
whose CI run passed. Jobs the change cannot affect are skipped, and the scope
job logs why. Obsolete runs for the same pull request or main ref are cancelled; the
separate publish workflow is never included in that cancellation scope and
never consumes CI build outputs.

Navigate from a workflow to the root script it invokes, then to the owning
tooling test or component README. From the repository root, run
`pnpm lint:policy`, `pnpm lint:documentation`, and `pnpm format:check`; the main
workflow runs the authoritative quality and package-test commands plus the
client renderer E2E gate.

Canonical CI, dependency, and local-command details live in the
[development guide](../docs/contributing/development.mdx), with security and evidence rules
in [AGENTS.md](../AGENTS.md) and documentation routing in
[documentation index](../AGENTS.md#documentation-map).
