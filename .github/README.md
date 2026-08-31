# GitHub Automation

`.github/` owns repository-hosted GitHub configuration. Its current executable
surface is `workflows/*.yml`; future local actions must live in a focused child
with an `action.yml` and must not hide product policy or credentials.

Workflows orchestrate repository commands instead of reimplementing their
logic. They use least-privilege permissions, immutable third-party action and
container references, bounded timeouts, and explicit artifact retention. CI is
evidence for the exact commit and runner it executes, not a release claim.

Navigate from a workflow to the root script it invokes, then to the owning
tooling test or component README. From the repository root, run
`pnpm lint:policy`, `pnpm lint:documentation`, and `pnpm format:check`; the main
workflow runs the authoritative `pnpm check` sequence.

Canonical CI, dependency, and local-command details live in the
[development guide](../packages/README.md#development), with security and evidence rules
in [AGENTS.md](../AGENTS.md) and documentation routing in
[documentation index](../AGENTS.md#documentation-map).
