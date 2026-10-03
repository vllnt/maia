import type { LocalNodeRequestMethod } from "../local-node/node-api/index.js";
import { DEFAULT_SESSION_LIST_PAGE_SIZE } from "../session/index.js";
import { SESSION_ROLE_OPERATIONS } from "../session-guard/index.js";

import {
  inputSchemaFor,
  requestParametersEffectSchemas,
} from "./input-schema.js";

type ToolEntry = {
  readonly description: string;
  readonly destructive?: true;
  readonly operation: LocalNodeRequestMethod;
  readonly readOnly?: true;
};

/**
 * The operations an external coordinator (Claude Code, Codex) may call as MCP
 * tools, and the coordinator principal's whole allow list: `maia mcp`
 * identifies itself as that principal, and the Node refuses it every other
 * operation with `role_denied`. It may create and drive Sessions and send
 * turns. Answering approvals and interactions, confirming previews,
 * approving executables, and creating or changing accounts, integrations,
 * Projects and containers stay with a person and have no tool.
 */
const COORDINATOR_TOOLS = [
  {
    description:
      "Report whether the local Maia Node is ready, with its storage and process health.",
    operation: "node.status",
    readOnly: true,
  },
  {
    description:
      "List Projects. First page: omit afterCursor; next page: afterCursor set to the result nextCursor.",
    operation: "project.list",
    readOnly: true,
  },
  {
    description: "Show one Project and its repositories.",
    operation: "project.show",
    readOnly: true,
  },
  {
    description:
      "Show a Project's fan-out guards: the depth of child Sessions, live children per parent Session, messages per Session per minute and leases per Session. Revision 0 means the defaults; only a person changes them.",
    operation: "project.guard.show",
    readOnly: true,
  },
  {
    description:
      "List a Project's Workspaces; a Session runs in exactly one Workspace. First page: omit afterCursor; next page: afterCursor set to the result nextCursor.",
    operation: "workspace.list",
    readOnly: true,
  },
  {
    description: "Show one Workspace.",
    operation: "workspace.show",
    readOnly: true,
  },
  {
    description:
      'List accounts (Connections): claude-code and codex-cli worker accounts and AI gateways (executor "gateway"), with state, slot cap and limitedUntil. First page: omit afterCursor; next page: afterCursor set to the result nextCursor.',
    operation: "connection.list",
    readOnly: true,
  },
  {
    description: "Show one account (Connection).",
    operation: "connection.show",
    readOnly: true,
  },
  {
    description:
      "Detect the installed Claude Code and Codex CLIs on this Node: binary path and version, sign-in kind (vendor-login, custom-endpoint with its host, none or unknown), the system-default account and whether the executable is approved. Reads nothing secret; a person runs maia setup to use them.",
    operation: "connection.detect",
    readOnly: true,
  },
  {
    description:
      "List the models a gateway Connection serves, read from the gateway now. Pass an id as model to session_create with that connectionId.",
    operation: "connection.models.list",
    readOnly: true,
  },
  {
    description:
      "Show an account's usage: 5-hour and weekly windows (usedPercent, resetsAt), plan, and reset credits. Set refresh to read the vendor now.",
    operation: "connection.usage.show",
    readOnly: true,
  },
  {
    description: `List Sessions with state, revision and attention: one Project, or the whole Node without projectId; filter by states or attention: true. First page: omit afterCursor; next page: afterCursor set to the result nextCursor. limit defaults to ${String(DEFAULT_SESSION_LIST_PAGE_SIZE)}.`,
    operation: "session.list",
    readOnly: true,
  },
  {
    description:
      "Show one Session: state, revision (needed by every Session mutation) and executor.",
    operation: "session.show",
    readOnly: true,
  },
  {
    description:
      "List Claude Code and Codex sessions on this machine that Maia did not start: metadata only (ids, directory, repository, last activity, live or ended), grouped by Git repository. Content fields need includeContentFields. Next page: cursor set to the result nextCursor.",
    operation: "discovery.sessions.list",
    readOnly: true,
  },
  {
    description:
      "Read a bounded page of a native Claude Code or Codex session's past messages (text and summarized tool calls), by adopted Session or native id. Nothing is stored.",
    operation: "session.history.read",
    readOnly: true,
  },
  {
    description:
      'Create a Session in a Workspace. Set executor ("codex-cli" or "claude-code") to let the Node pick the account with the most usage left, or connectionId to bind one account; a gateway connectionId also needs executor and may take a model; expectedRevision is "0". Without worktree the worker only reads the Workspace; with worktree.baseRef (a branch, tag or commit) it codes in its own new worktree on branch maia/<workspace-id>. Choose a unique commandId and reuse it to retry. The result\'s session.id is the sessionId the other Session tools take.',
    operation: "session.create",
  },
  {
    description:
      "Admit a created Session for launch at its current revision. The receipt confirms admission only; poll session_show until the state is running, which also returns the revision turn_send needs. Fails as saturated when the Node, the account slots or its limit window are full.",
    operation: "session.start",
  },
  {
    description:
      "Live runtime view of running Sessions (or the listed ones): running turn and elapsed time, activity, idle time, process usage and health (idle, working, stalled).",
    operation: "session.observe",
    readOnly: true,
  },
  {
    description:
      'Durable Session history, up to 32 events per page. First page: afterSessionCursor "0"; next page: nextSessionCursor.',
    operation: "session.events.list",
    readOnly: true,
  },
  {
    description:
      "Stop a Session at its current revision: queued turns fail, a running turn settles outcome-unknown, and the Session keeps its vendor thread for resume.",
    destructive: true,
    operation: "session.stop",
  },
  {
    description:
      "Resume a stopped or failed Session at its current revision, on its recorded vendor thread when it has one.",
    operation: "session.resume",
  },
  {
    description:
      "Show what a coding Session changed against its base revision: each file with its line counts and, unless stat is true, the patch (truncated past 48 KiB).",
    operation: "session.diff",
    readOnly: true,
  },
  {
    description:
      "Archive a coding Session at its current revision: stop it, commit any uncommitted work to its branch (kept) and remove its worktree after a delay. Merging, rebasing and pull requests stay with a person.",
    destructive: true,
    operation: "session.archive",
  },
  {
    description:
      "Send one text prompt to a running Session at its current revision (session_show, or the sessionRevision of its newest turn); the turn queues behind any running turn. A stale revision fails with a message naming the current one.",
    operation: "turn.send",
  },
  {
    description:
      "Show one turn: state, revision, failure reason and, once completed, the response text.",
    operation: "turn.show",
    readOnly: true,
  },
  {
    description:
      "Hold up to waitMilliseconds (at most 4000, so one call stays inside the 5-second request deadline) until all (mode all) or any (mode any) listed turns settle; call again to keep waiting.",
    operation: "turn.wait",
    readOnly: true,
  },
  {
    description:
      "Interrupt a running turn at its Session's current revision (session_show, or turn_show's sessionRevision when it is the Session's newest turn). A stale revision fails with a message naming the current one.",
    destructive: true,
    operation: "turn.interrupt",
  },
  {
    description:
      "Lease 1-8 free TCP ports from this Node's range for a Session (sessionId) or for yourself. Leases are advisory and expire unless renewed; a bind probe proves each port free when granted. preferred is honored when it is inside the range and free. Choose a unique commandId and reuse it to retry.",
    operation: "port.lease.acquire",
  },
  {
    description:
      "Extend a port lease by its time to live at the lease's current revision.",
    operation: "port.lease.renew",
  },
  {
    description:
      "Release a port lease; releasing a lease that already ended succeeds and frees nothing more.",
    operation: "port.lease.release",
  },
  {
    description:
      "List active port leases, optionally for one Session, with whether a process listens on each port now and the Node's range. Next page: afterCursor set to the result nextCursor.",
    operation: "port.lease.list",
    readOnly: true,
  },
  {
    description:
      "Record a Run ledger: a task graph (tasks[].clientKey, dependsOn, objective) in a Workspace whose tasks you dispatch to executor Sessions. Choose a unique commandId and reuse it to retry.",
    operation: "run.ledger.create",
  },
  {
    description:
      "List a Workspace's Run ledgers with their state and task counts, to find your Run again after a restart. Next page: afterCursor set to the result nextCursor.",
    operation: "run.ledger.list",
    readOnly: true,
  },
  {
    description:
      "List a Run's tasks with state (blocked, ready, active, succeeded, stopped), revision and dispatches (Session, turn). Set ready to true for exactly the tasks a dispatch accepts now. This is the coordinator's whole state.",
    operation: "run.ledger.task.list",
    readOnly: true,
  },
  {
    description:
      "Show one task with its objective and every dispatch's settlement evidence.",
    operation: "run.ledger.task.show",
    readOnly: true,
  },
  {
    description:
      "Dispatch a ready task to a running codex-cli or claude-code Session in the Run's Workspace: the Node queues the task objective as a turn at the task's and Session's current revisions. Wait on the returned turn. Reuse commandId to retry.",
    operation: "run.ledger.task.dispatch",
  },
  {
    description:
      'Settle a task\'s active dispatch once its turn settled: outcome "succeeded" (needs a completed turn) or "failed", the dispatch Session, optional later turnId and evidence. A third failed dispatch stops the task. Reuse commandId to retry.',
    operation: "run.ledger.task.settle",
  },
  {
    description:
      "List what workers wait on a person for: command and patch approvals, tool calls outside their profile and questions, pending by default (pendingOnly false adds resolved ones), optionally for one Session. Only a person answers them, with maia approve, deny or answer; tell the user what is waiting.",
    operation: "approval.list",
    readOnly: true,
  },
  {
    description:
      "Show one approval request: the exact command, patch summary, tool call or question, its Session, turn, expiry and how it was resolved.",
    operation: "approval.show",
    readOnly: true,
  },
  {
    description:
      "Show the receipt of a command id; use it before retrying after an unknown outcome.",
    operation: "receipt.get",
    readOnly: true,
  },
] as const satisfies readonly ToolEntry[];

export type CoordinatorToolOperation =
  (typeof COORDINATOR_TOOLS)[number]["operation"];

export const COORDINATOR_TOOL_OPERATIONS: readonly CoordinatorToolOperation[] =
  COORDINATOR_TOOLS.map((tool) => tool.operation);

export type CoordinatorToolDefinition = {
  readonly description: string;
  readonly destructive: boolean;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly name: string;
  readonly operation: CoordinatorToolOperation;
  readonly readOnly: boolean;
};

/** MCP tool names allow letters, digits, `_` and `-`: `session.events.list` → `session_events_list`. */
export const coordinatorToolName = (operation: string): string =>
  operation.replaceAll(/[.-]/gu, "_");

/** Tool definitions with input schemas generated from the protocol schemas. */
export const coordinatorToolDefinitions =
  (): readonly CoordinatorToolDefinition[] => {
    const parameters = requestParametersEffectSchemas();
    return COORDINATOR_TOOLS.map(
      (tool: ToolEntry & { readonly operation: CoordinatorToolOperation }) => {
        const schema = parameters.get(tool.operation);
        if (schema === undefined)
          throw new Error(`No request schema for ${tool.operation}.`);
        return {
          description: tool.description,
          destructive: tool.destructive === true,
          inputSchema: inputSchemaFor(schema),
          name: coordinatorToolName(tool.operation),
          operation: tool.operation,
          readOnly: tool.readOnly === true,
        };
      },
    );
  };

/** A worker's MCP projection of the existing Session role, with no new authority. */
export type WorkerToolDefinition = Omit<
  CoordinatorToolDefinition,
  "operation"
> & {
  readonly operation: LocalNodeRequestMethod;
};

export const workerToolDefinitions = (): readonly WorkerToolDefinition[] => {
  const definitions: readonly WorkerToolDefinition[] =
    coordinatorToolDefinitions();
  const context = requestParametersEffectSchemas().get("context.show");
  if (context === undefined) throw new Error("No context.show schema.");
  const tools = new Map(definitions.map((tool) => [tool.operation, tool]));
  tools.set("context.show", {
    description:
      "Show this Session's identity, Workspace and allowed operations. Never returns its credential.",
    destructive: false,
    inputSchema: inputSchemaFor(context),
    name: "context_show",
    operation: "context.show",
    readOnly: true,
  });
  return SESSION_ROLE_OPERATIONS.worker.map((operation) => {
    const tool = tools.get(operation);
    if (tool === undefined) throw new Error(`No worker tool for ${operation}.`);
    return operation === "session.list"
      ? {
          ...tool,
          description: `List Sessions in this worker's Project only. First page: omit afterCursor; next page: afterCursor set to the result nextCursor. limit defaults to ${String(DEFAULT_SESSION_LIST_PAGE_SIZE)}.`,
        }
      : tool;
  });
};
