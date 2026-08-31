# Maia CLI reference target

Status: proposed `v1alpha1` contract. None of these commands is implemented yet.

The CLI is the first MaiaOS product surface and the reference UX for API, SDK, voice, desktop, and mobile. Except for local bootstrap commands that must work while the server is down, every CLI path maps to one canonical operation ID by replacing spaces with dots.

## Invocation

```text
maia [global options] <command> [subcommand] [arguments]
```

Global options:

| Option | Meaning |
| --- | --- |
| `--endpoint <url>` | Maia server URL; defaults to the active profile. |
| `--profile <name>` | Select a local connection/profile. |
| `--factory <id>` | Default Factory selector for commands that accept one. |
| `--output <human|json|jsonl>` | Stable output format; `human` is default in a TTY. |
| `--json` | Alias for `--output json`. |
| `--quiet` | Suppress non-result human output. |
| `--timeout <duration>` | Client deadline such as `10s` or `2m`. |
| `--request-id <id>` | Caller-supplied correlation ID. |
| `--idempotency-key <key>` | Stable key reused for one logical mutation. |
| `--expected-revision <revision>` | Compare-and-set revision for a mutation. |
| `--trace` | Print sanitized local transport diagnostics. |
| `--help`, `-h` | Help for the selected command. |
| `--version`, `-V` | Version and protocol compatibility. |

Common selectors:

- `<factory>`: Factory ID or unambiguous slug.
- `<task>`, `<run>`, `<session>`, `<worker>`, `<node>`: exact prefixed ID; fuzzy matching is display-only.
- `--state <csv>`: explicit lifecycle filter.
- `--limit <n> --cursor <cursor>`: cursor pagination.
- `--since <RFC3339|duration>` and `--until <RFC3339>`: time bounds.

## Mutation protocol

Modes in the tables:

- `Q`: query; executes immediately and never changes durable state.
- `S`: bounded session/lifecycle action; executes immediately with a receipt.
- `C`: consequential command; always preview then explicit confirmation.

For a `C` command, the first invocation creates a preview. In a TTY the CLI displays the exact normalized target set, input, revision, policy, and effects, then asks for confirmation. Scripts use two calls:

```bash
maia task create --factory maiaos --title "Implement factory list" --preview-only --json
maia operation confirm prv_01... --digest sha256:... --json
```

There is no global `--yes` flag. A confirmation is valid only for its preview ID, digest, actor, target set, expected revision, and expiry.

## Local and bootstrap commands

These commands are CLI-only because they must work before or while the server is unavailable.

| Command | Key arguments | Purpose |
| --- | --- | --- |
| `maia version` | `--json` | CLI, protocol, config, and server compatibility. |
| `maia completion <bash|zsh|fish>` |  | Print shell completion. |
| `maia init [path]` | `--factory <id>`, `--preview-only` | Preview then create a minimal `.maia` tree. |
| `maia doctor` | `--section <cli|config|server|pi|voice|tailnet>` | Read-only local diagnostics. |
| `maia config path` |  | Print resolved config and data paths. |
| `maia config show` | `--resolved`, `--sources` | Show effective config with provenance. |
| `maia config validate [path]` | `--strict` | Validate schemas and references without writes. |
| `maia config explain <key>` |  | Explain value, source, default, and policy. |
| `maia config set <key> <value>` | `--scope <user|repo>` | Preview and write non-secret config. |
| `maia secret set <name>` | `--stdin` | Store a secret through an interactive secure prompt or stdin. |
| `maia secret status [name]` |  | Show presence and source, never the value. |
| `maia secret delete <name>` |  | Preview and remove one secret. |
| `maia server install` | `--user` | Preview and install the launchd service. |
| `maia server uninstall` |  | Preview and remove service registration, not data. |
| `maia server start|stop|restart` |  | Control the local supervised service. |
| `maia server status` | `--watch` | Service, process, readiness, version, and port. |
| `maia server logs` | `--follow`, `--since`, `--level` | Sanitized structured logs. |
| `maia tailnet setup` | `--https-port <port>` | Preview and configure tailnet-only Tailscale Serve. |
| `maia tailnet status` |  | Show Serve URL, TLS, ACL evidence, and reachability. |
| `maia tailnet disable` | `--https-port <port>` | Preview and disable the exact Serve mapping. |
| `maia api openapi` | `--output <file|stdout>` | Export generated OpenAPI. |
| `maia api asyncapi` | `--output <file|stdout>` | Export event-stream contract. |
| `maia api schema <name>` |  | Print a canonical JSON Schema. |

## Generic operations

| Command | Operation ID | Mode | Key arguments |
| --- | --- | --- | --- |
| `maia operation list` | `operation.list` | Q | `--kind`, `--risk`, `--voice` |
| `maia operation show <id>` | `operation.show` | Q |  |
| `maia operation execute <id>` | selected ID | Q/S | `--input <json|@file>` |
| `maia operation preview <id>` | selected ID | Q | `--input <json|@file>` |
| `maia operation confirm <preview>` | `operation.confirm` | C | `--digest` |
| `maia operation cancel <preview>` | `operation.cancel` | S |  |

`execute` refuses a `C` operation. It cannot be used to bypass preview/confirmation.

## Fleet and nodes

| Command | Operation ID | Mode | Key arguments |
| --- | --- | --- | --- |
| `maia fleet status` | `fleet.status` | Q | `--fresh-within <duration>` |
| `maia fleet inspect` | `fleet.inspect` | Q | `--include <factories,nodes,runs,blockers>` |
| `maia fleet hold` | `fleet.hold` | C | `--reason` |
| `maia fleet resume` | `fleet.resume` | C | `--reason` |
| `maia node list` | `node.list` | Q | `--state`, pagination |
| `maia node show <node>` | `node.show` | Q |  |
| `maia node doctor <node>` | `node.doctor` | Q | `--probe <capability>` |
| `maia node drain <node>` | `node.drain` | C | `--deadline`, `--reason` |
| `maia node resume <node>` | `node.resume` | C | `--reason` |
| `maia node reconcile <node>` | `node.reconcile` | C | `--evidence-after <cursor>` |

`fleet.hold` stops new admission; it does not silently terminate active runs.

## Factories and swarms

| Command | Operation ID | Mode | Key arguments |
| --- | --- | --- | --- |
| `maia factory list` | `factory.list` | Q | `--state`, pagination |
| `maia factory show <factory>` | `factory.show` | Q | `--revision` |
| `maia factory status <factory>` | `factory.status` | Q | `--fresh-within` |
| `maia factory create <id>` | `factory.create` | C | `--from <path>`, `--repo <path|url>` |
| `maia factory update <factory>` | `factory.update` | C | `--from <path>`, `--revision` |
| `maia factory enable <factory>` | `factory.enable` | C | `--revision`, `--reason` |
| `maia factory disable <factory>` | `factory.disable` | C | `--reason` |
| `maia factory archive <factory>` | `factory.archive` | C | `--reason` |
| `maia factory reconcile <factory>` | `factory.reconcile` | C | `--config-revision`, `--evidence-after` |
| `maia swarm list` | `swarm.list` | Q | `--factory`, `--state` |
| `maia swarm show <swarm>` | `swarm.show` | Q | `--include <assignments,runs,blockers>` |
| `maia swarm plan` | `swarm.plan` | Q | `--factory`, `--task <id>...`, `--agents <csv>` |
| `maia swarm launch <plan>` | `swarm.launch` | C | `--digest`, `--budget` |
| `maia swarm hold <swarm>` | `swarm.hold` | C | `--reason` |
| `maia swarm resume <swarm>` | `swarm.resume` | C | `--reason` |
| `maia swarm stop <swarm>` | `swarm.stop` | C | `--reason`, `--settle <cancel|interrupt>` |

A Swarm is a server projection over exact assignments and runs. `swarm.launch` consumes a previously generated immutable plan; it does not accept an implicit whole-fleet target.

## Agents, skills, and rules

| Command | Operation ID | Mode | Key arguments |
| --- | --- | --- | --- |
| `maia agent list` | `agent.list` | Q | `--factory`, `--enabled` |
| `maia agent show <agent>` | `agent.show` | Q | `--revision` |
| `maia agent validate <path|agent>` | `agent.validate` | Q | `--strict` |
| `maia agent create <id>` | `agent.create` | C | `--factory`, `--from` |
| `maia agent update <agent>` | `agent.update` | C | `--from`, `--revision` |
| `maia agent enable|disable <agent>` | `agent.enable` / `agent.disable` | C | `--reason` |
| `maia agent assign <agent>` | `agent.assign` | C | `--task`, `--worker-profile`, `--revision` |
| `maia agent unassign <assignment>` | `agent.unassign` | C | `--reason` |
| `maia skill list` | `skill.list` | Q | `--factory`, `--source` |
| `maia skill show <skill>` | `skill.show` | Q | `--revision`, `--provenance` |
| `maia skill validate <path|skill>` | `skill.validate` | Q | `--strict` |
| `maia skill install <source>` | `skill.install` | C | `--factory`, `--digest`, `--revision` |
| `maia skill update <skill>` | `skill.update` | C | `--source`, `--digest` |
| `maia skill remove <skill>` | `skill.remove` | C | `--factory`, `--reason` |
| `maia skill test <skill>` | `skill.test` | S | `--fixture`, `--model-policy` |
| `maia rule list` | `rule.list` | Q | `--factory`, `--kind` |
| `maia rule show <rule>` | `rule.show` | Q | `--revision` |
| `maia rule validate <path|rule>` | `rule.validate` | Q | `--strict` |
| `maia rule explain <rule>` | `rule.explain` | Q | `--operation`, `--input <json|@file>` |
| `maia rule test <rule>` | `rule.test` | Q | `--fixture`, `--expected <allow|deny|confirm>` |

## Routines and crons

| Command | Operation ID | Mode | Key arguments |
| --- | --- | --- | --- |
| `maia routine list` | `routine.list` | Q | `--factory`, `--enabled` |
| `maia routine show <routine>` | `routine.show` | Q | `--revision` |
| `maia routine validate <path|routine>` | `routine.validate` | Q | `--strict` |
| `maia routine run <routine>` | `routine.run` | C | `--revision`, `--input <json|@file>` |
| `maia routine pause <run>` | `routine.pause` | C | `--reason` |
| `maia routine resume <run>` | `routine.resume` | C | `--reason` |
| `maia routine stop <run>` | `routine.stop` | C | `--reason` |
| `maia cron list` | `cron.list` | Q | `--factory`, `--enabled` |
| `maia cron show <cron>` | `cron.show` | Q | `--revision`, `--next <n>` |
| `maia cron validate <path|cron>` | `cron.validate` | Q | `--strict` |
| `maia cron enable|disable <cron>` | `cron.enable` / `cron.disable` | C | `--revision`, `--reason` |
| `maia cron run-now <cron>` | `cron.run-now` | C | `--revision`, `--scheduled-for <time>` |

## Tasks, runs, sessions, and workers

| Command | Operation ID | Mode | Key arguments |
| --- | --- | --- | --- |
| `maia task list` | `task.list` | Q | `--factory`, `--state`, pagination |
| `maia task show <task>` | `task.show` | Q | `--include <runs,artifacts,receipts>` |
| `maia task create` | `task.create` | C | `--factory`, `--title`, `--goal`, `--acceptance <@file>`, `--depends-on <id>...`, `--priority` |
| `maia task cancel <task>` | `task.cancel` | C | `--reason` |
| `maia task retry <task>` | `task.retry` | C | `--from-run`, `--reason` |
| `maia task approve|reject <task>` | `task.approve` / `task.reject` | C | `--gate`, `--reason` |
| `maia run list` | `run.list` | Q | `--factory`, `--task`, `--state` |
| `maia run show <run>` | `run.show` | Q | `--include <session,worker,artifacts,receipt>` |
| `maia run events <run>` | `run.events` | Q | `--after <cursor>` |
| `maia run watch <run>` | `run.watch` | Q | `--after <cursor>`, `--follow` |
| `maia run steer <run> <message>` | `run.steer` | C | `--session`, `--delivery <next-turn|immediate>` |
| `maia run follow-up <run> <message>` | `run.follow-up` | C | `--session` |
| `maia run interrupt <run>` | `run.interrupt` | C | `--reason` |
| `maia session list` | `session.list` | Q | `--factory`, `--task`, `--state` |
| `maia session show <session>` | `session.show` | Q | `--include <lineage,usage>` |
| `maia session attach <session>` | `session.attach` | S | `--after <cursor>` |
| `maia session fork <session>` | `session.fork` | C | `--entry`, `--reason` |
| `maia session close <session>` | `session.close` | C | `--reason` |
| `maia worker list` | `worker.list` | Q | `--node`, `--profile`, `--state` |
| `maia worker show <worker>` | `worker.show` | Q | `--include <lease,capabilities>` |
| `maia worker doctor <worker>` | `worker.doctor` | Q | `--probe <pi,filesystem,model>` |
| `maia worker drain|resume <worker>` | `worker.drain` / `worker.resume` | C | `--reason`, `--deadline` |
| `maia worker quarantine|unquarantine <worker>` | `worker.quarantine` / `worker.unquarantine` | C | `--reason`, `--evidence` |
| `maia worker reconcile <worker>` | `worker.reconcile` | C | `--lease`, `--evidence-after` |

`task.retry` never creates work while a live or uncertain run owns the task. It first reconciles the prior run and reuses the logical task identity.

## Providers and models

| Command | Operation ID | Mode | Key arguments |
| --- | --- | --- | --- |
| `maia provider list` | `provider.list` | Q | `--kind <pi|a2a|voice>` |
| `maia provider show <provider>` | `provider.show` | Q |  |
| `maia provider probe <provider>` | `provider.probe` | S | `--capability`, `--model` |
| `maia model list` | `model.list` | Q | `--provider`, `--capability` |
| `maia model show <model>` | `model.show` | Q |  |
| `maia model probe <model>` | `model.probe` | S | `--capability` |

## A2A interoperability

| Command | Operation ID | Mode | Key arguments |
| --- | --- | --- | --- |
| `maia a2a card` | `a2a.card` | Q | `--extended` |
| `maia a2a peer list` | `a2a.peer.list` | Q | `--trusted`, `--capability` |
| `maia a2a peer show <peer>` | `a2a.peer.show` | Q | `--card`, `--verification` |
| `maia a2a peer verify <url|peer>` | `a2a.peer.verify` | S | `--expected-digest` |
| `maia a2a peer add <url>` | `a2a.peer.add` | C | `--name`, `--trust-policy`, `--expected-digest` |
| `maia a2a peer update <peer>` | `a2a.peer.update` | C | `--card-url`, `--expected-digest` |
| `maia a2a peer remove <peer>` | `a2a.peer.remove` | C | `--reason` |
| `maia a2a task send <peer>` | `a2a.task.send` | C | `--skill`, `--message`, `--data <@file>`, `--context` |
| `maia a2a task get <peer> <task>` | `a2a.task.get` | Q |  |
| `maia a2a task list <peer>` | `a2a.task.list` | Q | `--context`, `--state` |
| `maia a2a task watch <peer> <task>` | `a2a.task.watch` | Q | `--follow` |
| `maia a2a task cancel <peer> <task>` | `a2a.task.cancel` | C | `--reason` |

The CLI exposes Maia policy, trust, and receipts around the standard A2A lifecycle; it does not redefine A2A wire objects.

## Voice, devices, events, and receipts

| Command | Operation ID | Mode | Key arguments |
| --- | --- | --- | --- |
| `maia voice start` | `voice.start` | S | `--mode <push-to-talk|vad>`, `--provider`, `--open` |
| `maia voice stop <voice-session>` | `voice.stop` | S |  |
| `maia voice status [voice-session]` | `voice.status` | Q |  |
| `maia voice doctor` | `voice.doctor` | Q | `--microphone`, `--provider`, `--network` |
| `maia voice interrupt <voice-session>` | `voice.interrupt` | S |  |
| `maia voice history` | `voice.history` | Q | `--since`, `--retained-only` |
| `maia device pair` | `device.pair` | S | `--ttl <duration>`, `--base-url`, `--qr` |
| `maia device list` | `device.list` | Q | `--state` |
| `maia device show <device>` | `device.show` | Q |  |
| `maia device revoke <device>` | `device.revoke` | C | `--reason` |
| `maia event list` | `event.list` | Q | `--type`, `--subject`, `--after`, pagination |
| `maia event watch` | `event.watch` | Q | `--type`, `--subject`, `--after` |
| `maia event replay` | `event.replay` | Q | `--after`, `--until`, `--verify` |
| `maia receipt list` | `receipt.list` | Q | `--operation`, `--actor`, `--since` |
| `maia receipt show <receipt>` | `receipt.show` | Q | `--include <events,artifacts>` |
| `maia receipt verify <receipt>` | `receipt.verify` | Q | `--full` |

## Output and exit codes

Every JSON response uses the API envelope documented in [API.md](API.md). Human output may evolve before v1; JSON field names cannot change within a protocol minor version.

| Exit | Meaning |
| --- | --- |
| `0` | Success, including a successfully created preview. |
| `2` | CLI syntax or local validation error. |
| `3` | Authentication required or expired. |
| `4` | Authorization or policy denied. |
| `5` | Target not found or not visible. |
| `6` | Revision conflict, stale preview, or idempotency conflict. |
| `7` | Server unavailable or transport interrupted. |
| `8` | Operation accepted but final outcome requires later inspection. |
| `9` | Remote provider/A2A failure. |
| `10` | Internal invariant failure. |

