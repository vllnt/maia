import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaRegisteredFeatureOperation,
} from "../feature/index.js";
import type { LocalNodeRequestMethod } from "../local-node/node-api/index.js";
import { DEFAULT_SESSION_LIST_PAGE_SIZE } from "../session/index.js";
import { SESSION_ROLE_OPERATIONS } from "../session-guard/index.js";

import {
  inputSchemaFor,
  requestParametersEffectSchemas,
} from "./input-schema.js";

type CoordinatorOperationDescriptor = Extract<
  MaiaRegisteredFeatureOperation,
  { readonly projections: { readonly coordinator: object } }
>;

/**
 * The operations an external coordinator (Claude Code, Codex) may call as MCP
 * tools, and the coordinator principal's whole allow list: `maia mcp`
 * identifies itself as that principal, and the Node refuses it every other
 * operation with `role_denied`. Each is a feature descriptor whose
 * `projections.coordinator` names the tool. It may create and drive Sessions
 * and send turns. Answering approvals and interactions, confirming previews,
 * approving executables, and creating or changing accounts, integrations,
 * Projects and containers stay with a person and have no tool.
 */
const COORDINATOR_OPERATIONS: readonly CoordinatorOperationDescriptor[] =
  MAIA_FEATURE_OPERATIONS.filter(
    (operation): operation is CoordinatorOperationDescriptor =>
      operation.projections.coordinator !== false,
  );

export type CoordinatorToolOperation = CoordinatorOperationDescriptor["method"];

export const COORDINATOR_TOOL_OPERATIONS: readonly CoordinatorToolOperation[] =
  COORDINATOR_OPERATIONS.map(({ method }) => method);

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
    return COORDINATOR_OPERATIONS.map(({ method, projections }) => {
      const schema = parameters.get(method);
      if (schema === undefined)
        throw new Error(`No request schema for ${method}.`);
      return {
        description: projections.coordinator.description,
        destructive: projections.coordinator.destructive,
        inputSchema: inputSchemaFor(schema),
        name: coordinatorToolName(method),
        operation: method,
        readOnly: projections.coordinator.readOnly,
      };
    });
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
