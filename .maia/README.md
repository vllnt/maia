# `.maia`

This directory is the sole project-local Maia root.

Versioned intent:

- `maia.json` declares project-owned harness resources.
- No extension is loaded from this directory: `maia agent` loads only the extensions a person names with `--extension <path>`. The `extensionPolicy`, `extensionRoot` and `extensions` keys of `maia.json` are inert: no current reader uses them, and they stay until deployed Nodes carry SEC-2, because earlier releases refuse a configuration without them (ROADMAP row SEC-2b).
- Future `orchestrator/`, `swarm/`, `telemetry/`, and `evals/` intent remains schema-versioned and reviewable.

Private runtime state uses the ignored `.maia/state/` subtree. Its planned session layout is `state/sessions/<maia-session-id>/` with durable task and goal state, receipt/event references, and an append-only `transcript.jsonl`. Maia session IDs, not disposable Pi session IDs, name these records.

Do not commit `.maia/state/`, runtime databases, receipts, credentials, raw audio, transcripts, caches, customer data, or secrets. User-level configuration lives under `~/.maia`: `config.toml` for preferences and `auth.json` for provider credentials. Node projects OAuth pools from that auth file; provider credentials never become project resources or agent extensions.
