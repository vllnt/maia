# Coordinator tool registry

`coordinatorToolDefinitions()` lists the Node operations an external
coordinator (Claude Code or Codex acting as the brain) may call as MCP tools.
Each is a feature descriptor whose `projections.coordinator` names the tool
([D-102](https://maia-os.vllnt.com/en/docs/decisions#d-102)), in registry order.
There are 54 tools, and the reviewed allowlist in `registry.test.ts` names each
one with its `readOnly` and `destructive` hints.
`COORDINATOR_TOOL_OPERATIONS` is the same list as method IDs and the
coordinator principal's whole allowlist at the Node.

Each definition carries the tool name (`.` and `-` become `_`, so
`session.events.list` is `session_events_list`), a description, `readOnly` and
`destructive` hints, a draft-07 JSON Schema generated from the request union in
`local-node/effect-schema.ts`, and `sdkOperation`, the SDK operation the
operation's descriptor binds (`sdk.operation`: a method of the Node client, or
`call` for the typed call). The generator reads every request's `parameters`
member, so a tool's schema cannot drift from the wire contract, and a descriptor
with no Node SDK binding fails the definition and names the operation.
Optional fields render as absent-or-valid: the `null` branch Effect emits for
an optional field is removed, because the Node rejects `null`.

The registry grants nothing. A server built from it calls the Node with the
operator's local credential, exactly as the CLI does; the Node still validates,
authorizes, checks revisions and writes receipts. `approval.respond` is listed
but refused with `role_denied` unless the Project's guard grants coordinators
the answer (D-199, default none). Human-only operations
(accounts, integrations, executable approval, Project and container
confirmation, interaction answers) have no tool. `turn.send` is included even
though agent definitions mark it human-only: the coordinator is the operator's
own client, not a worker inside a Session.

Adding a tool means setting `projections.coordinator` (description, `readOnly`,
`destructive`) on the operation's descriptor and adding its row to the reviewed
allowlist test. Its schema and its SDK call are derived: the CLI binds each
call from `sdkOperation` (`apps/cli/src/mcp/calls.ts`) with no per-tool code. A
tool the registry exposes to MCP has a definition and a call, or one of these
fails and names the operation: the registry tests in this package, and
`calls.test.ts` and `server.test.ts` in the CLI, which run in PR CI with the
packages' other tests.

`workerToolDefinitions()` projects exactly `SESSION_ROLE_OPERATIONS.worker`,
and `workerToolDefinitions("orchestrator")` that role's list. A Session tool
is one `projections.session` entry on its operation's descriptor: the group
it loads with, and a description or hints where they differ from the
coordinator tool's. Its CLI call map uses SDK operations, and the Node
authenticates every call as the worker's Session. Changing a role requires
the matching descriptor entry; it never expands to the coordinator catalog.

`showSessionTools()` is the list the Node shows one Session: the groups its
facts show from the start, the ones it may load with `session_tools_show`
and the ones withheld (`session-projection.ts`). It decides what a list
names and grants nothing: the role gate answers every call. The page
`docs/getting-started/session-tools.mdx` holds the facts table and the
measured sizes.
