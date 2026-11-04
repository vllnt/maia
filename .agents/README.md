# Agent Operating Rules

`.agents/` holds repository-local operating rules for coordinators and
dispatched workers in this checkout. It is contributor support data, not Maia
product runtime state, protocol, or a source of shipped behavior.

The expected child is `rules/`. Those Markdown files say how agents should
plan, place, and execute work here. They are not `AGENTS.md`, not accepted
ADRs, and not a public Maia API. Do not store secrets, account-specific
limits, or ephemeral terminal identifiers in this tree.

Navigate with `rg --files .agents`. The
[repository rules](../AGENTS.md) govern product engineering constraints, the
[documentation index](../AGENTS.md#documentation-map) routes canonical documentation, and
the [orchestration specification](https://maia-os.vllnt.com/en/docs/maia-swarm/coordination) owns Maia's
product orchestration model; `.agents` does not replace any of them.
