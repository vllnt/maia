# Maia documentation

Architecture documents describe target contracts, not implemented behavior.
Current source status lives in the component READMEs and the
[roadmap](../ROADMAP.md).

## Start here

- [Repository README](../README.md): what Maia is, status and quick start
- [Development](./development.md): setup, parallel worktrees, local gates and CI
- [Benchmarks and codebase metrics](./benchmarks.md): the metric catalog,
  snapshots, base-against-head comparison and the regression policy
- [Release, update and compatibility](./release.md): channels, installer and
  updates
- [Source organization](./source-organization.md): folder and module rules
- [Effect boundaries](./effect.md): the Effect lint rules, boundary adapters
  and their baseline
- [Testing policy](./testing.md): real boundaries over mocks, time, coverage
  and the test-quality rules
- [Decision log](./decisions.md): why each architectural choice was made

## Swarm coordination

- [Swarm coordination: primitives and Skills](./maia-swarm/coordination.md)
- [External brain and vendor executors (v1)](./maia-swarm/external-executors.md)
- [Codex and Claude Code usability audit](./maia-swarm/usability-audit.md)
- [Maia Swarm architecture](./maia-swarm/architecture.md)
- [Coordinator](./coordinator.md)

## Components

- [Maia Node](./maia-node/architecture.md),
  [harness configuration](./maia-node/harness-configuration.md) and
  [local telemetry](./maia-node/telemetry.md)
- [Maia Agent](./maia-agent/architecture.md),
  [coordinator learning](./maia-agent/coordinator-learning.md), the
  [Pi harness migration](./maia-agent/pi-harness-migration.md) and its
  [port record](./maia-agent/pi-harness-port.md)
- [Providers and login](./providers/architecture.md)
- [Desktop and mobile clients](./clients/architecture.md), the
  [UI specification](./clients/ui.md), the
  [presentation runtime](./clients/presentation-runtime.md) and the
  [mobile connection proposal](./clients/mobile-connection-proposal.md)
- Portfolio and Workspace acceptance:
  [portfolio user stories](./clients/portfolio-user-stories.md),
  [portfolio dogfood suites](./clients/portfolio-dogfood.md),
  [Workspace hierarchy delivery](./clients/workspace-hierarchy-delivery.md) and
  [Workspace and Project stories](./clients/workspace-project-stories.md)

## Reference and operations

- [Normative contracts](./reference/contracts.md)
- [CLI reference](./reference/cli.md)
- [Operations and recovery](./operations.md)

## Direction: an organization's agent hub

- [Team Workspaces and Control Nodes](./team-workspaces-and-control-nodes.md)
- [Identity, authentication and tenancy](./maia-node/architecture.md#identity-authentication-and-tenancy)

Repository rules and the component map are in [`AGENTS.md`](../AGENTS.md).
