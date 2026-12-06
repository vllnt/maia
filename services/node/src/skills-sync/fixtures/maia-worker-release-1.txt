---
name: maia-worker
description: Use inside a Maia Session to reach the Maia Node with the maia CLI, such as checking your role, leasing a port or creating a child Session.
---

# Maia worker

`maia` acts as this Session with the credential in `MAIA_SESSION_CREDENTIAL`.
Always pass `--json`; never pass `--profile` or `--node`.

- `maia --json context show`: your `role`, `related.sessionId`,
  `related.workspaceId` and `allowedActions`, the only operations you may call.
- `maia --json status`: the Node is up.
- `maia --json port lease --purpose <label>` returns a port; bind only leased
  ports. Also `maia --json port list`, `maia --json port renew <lease-id>
--expected-revision <revision>` and `maia --json port release <lease-id>`.
- Orchestrator role only: `maia --json session create <workspace-id>
--executor <codex-cli|claude-code> --command-id <id>` creates a child in
  your own Workspace. Retry with the same command id. Your parent or a person
  starts it, sends its turns and reads its results.

Limits: depth (1 by default: no children), 8 live children and 8 port leases
per Session. A full limit exits 75 (depth: 70) and names the limit: report it,
do not retry.

Exit 77 (`role_denied`): outside your role; stop. Exit 69 or "Operation not
permitted": your sandbox cannot reach the Node; say so and go on without it.
