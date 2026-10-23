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

export const isAgentsRequest = (
  request: LocalNodeRequestPayload,
): request is AgentsRequest => request.method.startsWith("agents.");

export const parseAgentsRequest = (raw: unknown): AgentsRequest => {
  const value = localNodeRequestPayloadSchema.parse(raw);
  if (!isAgentsRequest(value))
    throw new TypeError("Expected an Agents request.");
  return value;
};

export const parseAgentsResult = (raw: unknown): AgentsResult => {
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
