import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaFeatureCoordinatorTool,
  type MaiaFeatureSessionTool,
  type MaiaRegisteredFeatureOperation,
} from "../feature/index.js";
import type { LocalNodeRequestMethod } from "../local-node/node-api/index.js";
import type { BotRole } from "../principal/index.js";
import { inputSchemaFor } from "../runtime-schema/effect-schema.js";
import {
  SESSION_ROLE_OPERATIONS,
  type SessionRole,
} from "../session-guard/index.js";
import type { SessionToolGroup } from "../session-tool/index.js";

import {
  coordinatorToolInputEffectSchemas,
  requestParametersEffectSchemas,
  sessionToolInputEffectSchemas,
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
 * and send turns. It answers approvals where the Project's guard grants
 * it (D-199). Answering interactions, confirming previews,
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
  /**
   * The SDK operation the operation's feature descriptor binds: a method of
   * the Node client, or `call` for the typed call. The tool runs that operation.
   */
  readonly sdkOperation: string;
};

/** MCP tool names allow letters, digits, `_` and `-`: `session.events.list` → `session_events_list`. */
export const coordinatorToolName = (operation: string): string =>
  operation.replaceAll(/[.-]/gu, "_");

/** The operations whose own policy says they read. A tool's `readOnly` hint is a label; this is the policy the Node enforces. */
const READ_RISK_OPERATIONS: ReadonlySet<string> = new Set(
  COORDINATOR_OPERATIONS.filter(({ policy }) => policy.risk === "read").map(
    ({ method }) => method,
  ),
);

/**
 * The tools a bot lists (B3): a `reader` lists the coordinator tools that
 * read, and an `operator` lists every one. A bot never runs a tool that
 * changes something: the Node answers it with a confirmation request for a
 * person, so the role bounds what a bot may propose, never what it executes.
 * A tool counts as a read when its hint and its operation's policy risk both
 * say read. A tool whose hint says read but whose policy says otherwise
 * counts as one that changes something, for both roles.
 */
export const botToolDefinitions = (
  role: BotRole,
): readonly CoordinatorToolDefinition[] =>
  coordinatorToolDefinitions()
    .map((definition) => ({
      ...definition,
      readOnly:
        definition.readOnly && READ_RISK_OPERATIONS.has(definition.operation),
    }))
    .filter(({ readOnly }) => role === "operator" || readOnly);

/**
 * The Node SDK operation an operation's descriptor binds. A tool without one
 * has no call to run, so the definition fails and names the operation.
 */
const sdkOperationOf = (operation: LocalNodeRequestMethod): string => {
  const sdk = MAIA_FEATURE_OPERATIONS.find(
    ({ method }) => method === operation,
  )?.sdk;
  if (sdk === undefined || sdk === false || sdk.client !== "local-node")
    throw new Error(`No Node SDK operation for ${operation}.`);
  return sdk.operation;
};

/** Tool definitions with input schemas generated from the protocol schemas. */
export const coordinatorToolDefinitions =
  (): readonly CoordinatorToolDefinition[] => {
    const parameters = requestParametersEffectSchemas();
    return COORDINATOR_OPERATIONS.map(({ method, projections }) => {
      const schema =
        coordinatorToolInputEffectSchemas.get(method) ?? parameters.get(method);
      if (schema === undefined)
        throw new Error(`No request schema for ${method}.`);
      return {
        description: projections.coordinator.description,
        destructive: projections.coordinator.destructive,
        inputSchema: inputSchemaFor(schema),
        name: coordinatorToolName(method),
        operation: method,
        readOnly: projections.coordinator.readOnly,
        sdkOperation: sdkOperationOf(method),
      };
    });
  };

/**
 * The draft-07 JSON Schema of every Node operation's parameters, by operation
 * ID, generated from the request schemas the Node validates.
 */
export const operationParametersJsonSchemas = (): Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> =>
  Object.fromEntries(
    [...requestParametersEffectSchemas()]
      .map(([method, schema]) => [method, inputSchemaFor(schema)] as const)
      .sort(([left], [right]) => Number(left > right) - Number(left < right)),
  );

/** A Session's MCP tool: one operation its role holds, with no new authority. */
export type WorkerToolDefinition = Omit<
  CoordinatorToolDefinition,
  "operation"
> & {
  readonly operation: LocalNodeRequestMethod;
};

type SessionOperationDescriptor = Extract<
  MaiaRegisteredFeatureOperation,
  { readonly projections: { readonly session: object } }
>;

/**
 * Every operation a Session's tool list may name, by operation ID: the
 * feature descriptors that carry `projections.session`. The entry holds the
 * tool's text, group and hints; `SESSION_ROLE_OPERATIONS` holds who may call.
 */
const SESSION_TOOL_OPERATIONS: ReadonlyMap<
  LocalNodeRequestMethod,
  SessionOperationDescriptor
> = new Map(
  MAIA_FEATURE_OPERATIONS.filter(
    (operation): operation is SessionOperationDescriptor =>
      "session" in operation.projections,
  ).map((operation) => [operation.method, operation]),
);

const sessionToolOperation = (
  operation: LocalNodeRequestMethod,
): SessionOperationDescriptor => {
  const descriptor = SESSION_TOOL_OPERATIONS.get(operation);
  if (descriptor === undefined)
    throw new Error(
      `No Session tool for ${operation}: add projections.session to its feature descriptor.`,
    );
  return descriptor;
};

/** The group the Node shows an operation's Session tool with. */
export const sessionToolGroup = (
  operation: LocalNodeRequestMethod,
): SessionToolGroup =>
  sessionToolOperation(operation).projections.session.group;

/** The Node keeps these calls to the Session's own children, so the tool says it. */
const CHILD_REACH = " Reaches your own child Sessions only.";

/** The Node stores these calls as a proposal for a person, so the tool says it. */
const PERSON_CONFIRMS =
  " A person confirms it from their inbox; nothing runs before.";

const sessionToolDefinition = (
  { method, projections }: SessionOperationDescriptor,
  parameters: ReturnType<typeof requestParametersEffectSchemas>,
): WorkerToolDefinition => {
  const session: MaiaFeatureSessionTool = projections.session;
  const coordinator: false | MaiaFeatureCoordinatorTool =
    projections.coordinator;
  const description =
    session.description ??
    (coordinator === false ? undefined : coordinator.description);
  const schema = parameters.get(method);
  if (description === undefined || schema === undefined)
    throw new Error(`No Session tool text or request schema for ${method}.`);
  return {
    description: `${description}${session.reach === "children" ? CHILD_REACH : ""}${session.confirmedBy === "person" ? PERSON_CONFIRMS : ""}`,
    destructive:
      session.destructive ?? (coordinator !== false && coordinator.destructive),
    inputSchema: inputSchemaFor(
      sessionToolInputEffectSchemas.get(method) ?? schema,
    ),
    name: coordinatorToolName(method),
    operation: method,
    readOnly:
      session.readOnly ?? (coordinator !== false && coordinator.readOnly),
    sdkOperation: sdkOperationOf(method),
  };
};

/** The tools of a Session credential's role; every Session's MCP server is the `worker` one. */
export const workerToolDefinitions = (
  role: SessionRole = "worker",
): readonly WorkerToolDefinition[] => {
  const parameters = requestParametersEffectSchemas();
  return SESSION_ROLE_OPERATIONS[role].map((operation) =>
    sessionToolDefinition(sessionToolOperation(operation), parameters),
  );
};
