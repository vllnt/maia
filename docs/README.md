# Maia documentation

Architecture documents describe target contracts, not implemented behavior.
Current source status lives in the [repository README](../README.md), the
[roadmap](../ROADMAP.md) and `maia help --json`.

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
- [Skills: standard operating procedures](./skills.md): writing, pinning,
  keeping current, delivering and tracing Skills
- [External brain and vendor executors (v1)](./maia-swarm/external-executors.md)
- [Codex and Claude Code usability audit](./maia-swarm/usability-audit.md)
- [Maia Swarm architecture](./maia-swarm/architecture.md)
- [S47 OpenShell containment](./maia-swarm/openshell-containment.md): the planned containment design.
- [Multi-server execution](./maia-swarm/multi-server-execution.md): placement, enrollment and the full Desktop.
- [Completed swarm slices](./maia-swarm/completed-slices.md): completion
  notes moved out of the roadmap
- [Maia extensions](./maia-swarm/extensions.md): third-party and Maia
  verified extensions, authoring, the reviewed directory and the GitHub
  extension.

- [Maia builds Maia](./self-hosting.md): self-hosting SH0–SH3, the
  autonomous development loop and the rules for parallel agents.
- A managed version is planned; it is tracked outside this repository ([D-205](./decisions.md#d-205)).

- [Agent operations acceptance](./maia-swarm/agent-operations.md): acceptance
  for S53–S73
- [Coordinator](./coordinator.md)

## Components

- [Maia Node](./maia-node/architecture.md),
  [harness configuration](./maia-node/harness-configuration.md) and
  [local telemetry](./maia-node/telemetry.md)
- [Zero-impact updates](./maia-node/zero-impact-updates.md) (the recovery
  contract) and its [spikes](./maia-node/zero-impact-updates-spikes.md)
- [Maia Agent](./maia-agent/architecture.md),
  [coordinator learning](./maia-agent/coordinator-learning.md), the
  [Pi harness migration](./maia-agent/pi-harness-migration.md) and its
  [port record](./maia-agent/pi-harness-port.md)
- [Providers and login](./providers/architecture.md)
- [Desktop and mobile clients](./clients/architecture.md), the
  [UI specification](./clients/ui.md), the
  [presentation runtime](./clients/presentation-runtime.md), the
  [portfolio voice contract](./clients/portfolio-voice-contract.md) and the
  [mobile connection proposal](./clients/mobile-connection-proposal.md)
- Portfolio and Workspace acceptance:
  [portfolio user stories](./clients/portfolio-user-stories.md),
  [portfolio dogfood suites](./clients/portfolio-dogfood.md),
  [Workspace hierarchy delivery](./clients/workspace-hierarchy-delivery.md) and
  [Workspace and Project stories](./clients/workspace-project-stories.md)

## Reference and operations

- [Normative contracts](./reference/contracts.md)
- [Event core: envelope, journal, cursors, federation](./reference/events.md)
- [CLI reference](./reference/cli.md)
- [SDK reference](./reference/sdk.md)
- [Operations and recovery](./operations.md)
- [Enterprise readiness plan](./enterprise-readiness.md): standards, gaps and
  certification order

## Direction: an organization's agent hub

- [Team Workspaces and Control Nodes](./team-workspaces-and-control-nodes.md)
- [Feature coverage map](./feature-coverage.md): requested features mapped to
  Maia slices, or marked open or not planned
- [Identity, authentication and tenancy](./maia-node/architecture.md#identity-authentication-and-tenancy)

Repository rules and the component map are in [`AGENTS.md`](../AGENTS.md).
