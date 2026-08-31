# MaiaOS

MaiaOS is a private, CLI-first AI operating system for piloting agents, swarms, fleets, and product factories from one trusted control plane.

The first product goal is concrete: from a terminal, then by realtime voice, inspect the fleet, create and steer exact work, and receive durable evidence. A Host22 runs the authoritative server and Pi SDK workers. Desktop and Expo mobile clients connect privately over a tailnet.

## Status

Bootstrap and specification only. No Maia CLI, server, voice runtime, or app is implemented yet. This repository intentionally starts greenfield; no code was copied from `vllnt/maia-os`, `vllnt/harness`, or `vllnt/pi-config`.

## Product order

1. CLI and canonical operation contract.
2. Durable Effect server, Factory model, and Pi SDK worker.
3. Realtime voice using the same operations as the CLI and API.
4. Tauri desktop and Expo mobile clients using the same SDK.
5. A2A interoperability, swarms, crons, rules, and skills at fleet scale.

## Core invariant

Voice, CLI, HTTP API, SDK, and app controls are adapters over one operation registry.

| Surface | Example |
| --- | --- |
| Voice | “Maia, show fleet status.” |
| CLI | `maia fleet status` |
| SDK | `client.fleet.status({})` |
| API | `POST /v1/operations/fleet.status/execute` |
| Realtime tool | generated tool for `fleet.status` |

They use the same input schema, authorization, result schema, error codes, and receipts. A client or voice model never implements a second control plane.

TypeScript is Effect-first across the repository. Official Effect packages are the default for runtime, schema, config, RPC/HTTP, concurrency, streams, persistence, telemetry, clients, and tests. Native/framework APIs are kept at thin boundaries and wrapped as Effect services. Managed agent execution uses only the official `@mariozechner/pi-*` SDK packages.

## Planned repository

```text
apps/
  cli/          # primary product interface
  desktop/      # Tauri client
  mobile/       # Expo Router client
services/
  server/       # authoritative Effect service on the Host22
  pi-worker/    # out-of-process Pi SDK execution adapter
packages/
  protocol/     # schemas and canonical operation registry
  sdk/          # generated/typed client
  client-core/  # non-visual shared client runtime
  config/       # versioned .maia configuration
  testing/      # contract and conformance fixtures
.maia/          # versioned factories, agents, skills, routines, crons, rules
```

This structure is a target, not generated empty architecture. Packages are added only when their first vertical slice exists.

## Bootstrap

Requirements: Node 24, pnpm 11, Git, and GitHub CLI.

```bash
corepack enable
pnpm install
pnpm check
```

The lockfile will be created with the first implementation package. Dependencies must be pinned and reviewed before being added.

## Documentation

- [Architecture](ARCHITECTURE.md)
- [Roadmap](ROADMAP.md)
- [CLI reference target](docs/CLI.md)
- [API reference target](docs/API.md)
- [Realtime voice plan](docs/VOICE.md)
- [A2A, MCP, and Pi protocol boundaries](docs/PROTOCOLS.md)
- [Reference projects and official documentation](docs/REFERENCES.md)

## Product vocabulary

- **Fleet:** all registered Maia nodes and Factories.
- **Factory:** durable authority for one product or project: backlog, agents, rules, routines, skills, and evidence.
- **Swarm:** live projection of assignments and runs pursuing exact Factory tasks.
- **Node:** a machine that provides server or worker capacity.
- **Worker:** an execution process with a bounded profile and lease.
- **Agent:** a versioned role/capability definition, not a process.
- **Task:** durable desired work; a run is one execution attempt.

## License

Private and unlicensed until an explicit licensing decision is made.
