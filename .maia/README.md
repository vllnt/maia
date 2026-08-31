# `.maia`

This directory is the sole project-local Maia root.

Versioned intent:

- `maia.json` declares project-owned harness resources.
- `agent/extensions/` contains reviewed official-Pi extensions referenced by exact path and SHA-256 digest.
- Future `orchestrator/`, `swarm/`, `telemetry/`, and `evals/` intent remains schema-versioned and reviewable.

Private runtime state uses the ignored `.maia/state/` subtree. Its planned session layout is `state/sessions/<maia-session-id>/` with durable task and goal state, receipt/event references, and an append-only `transcript.jsonl`. Maia session IDs, not disposable Pi session IDs, name these records.

Do not commit `.maia/state/`, runtime databases, receipts, credentials, raw audio, transcripts, caches, customer data, or secrets. User-level configuration and reusable harness resources live under `~/.maia`. The planned Maia Providers capability will store private credential pools under owner-only `~/.maia/provider-pools/` and grant harness workers only selected, bounded credentials; provider pools never become project resources or agent extensions.
