import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  localNodeSuccessResultSchema,
} from "@maiaos/protocol";

export type AgentsRequest = Extract<
  LocalNodeRequestPayload,
  { method: `agents.${string}` }
>;
export type AgentsResult = Extract<
  LocalNodeSuccessResult,
  { method: `agents.${string}` }
>;

/** What the Agent store runs: detection reads the machine, not the database. */
export type AgentsStoreRequest = Exclude<
  AgentsRequest,
  { method: "agents.detect" }
>;
export type AgentsStoreResult = Exclude<
  AgentsResult,
  { method: "agents.detect" }
>;

export const isAgentsRequest = (
  request: LocalNodeRequestPayload,
): request is AgentsRequest => request.method.startsWith("agents.");

export const parseAgentsRequest = (raw: unknown): AgentsStoreRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isAgentsRequest(value) || value.method === "agents.detect")
    throw new TypeError("Expected an Agents request.");
  return value;
};

export const parseAgentsResult = (raw: unknown): AgentsStoreResult => {
  const value = localNodeSuccessResultSchema.parse(raw);
  if (
    value.method === "agents.list" ||
    value.method === "agents.show" ||
    value.method === "agents.change.preview" ||
    value.method === "agents.change.confirm"
  )
    return value;
  throw new TypeError("Expected an Agents result.");
};
