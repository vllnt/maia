---
name: maia-worker
description: Use inside a Maia coding Session to check your permissions and lease ports through Maia MCP tools.
---

# Maia worker

Reach Maia through the `maia_worker` MCP server; tool names may have the
prefix `mcp__maia_worker__`. The harness starts it outside your tool sandbox
with this Session's credential. Do not run the CLI from the sandbox, seek the
owner's credential, print credentials or change the server configuration.

- `context_show`: your ids and allowed actions, only when you need them.
- `session_list`: the Sessions in your Project.
- `node_status`: whether the Node is ready.
- `port_lease_acquire`: lease a port before binding one: a unique
  `commandId`, a `purpose` and `count: 1`. Bind only leased ports.
- `port_lease_list`: your leases and their revisions.
- `port_lease_renew`: pass `commandId`, `leaseId` and `expectedRevision`.
- `port_lease_release`: pass `commandId` and `leaseId` when finished.

Retry a mutation with the same command ID and input after an uncertain
result. A person creates children, starts them, sends turns and answers
approvals.

A `guard_` error names a Project limit: report it, do not retry. Authentication
or permission errors: stop and report. If the MCP server is unavailable, say
so and continue work that does not need Maia. Never widen the sandbox.
