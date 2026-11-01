import {
  type AgentChange,
  agentChangeSchema,
  type AgentsChangeConfirmParameters,
  type AgentsChangeConfirmResult,
  agentsChangeConfirmResultSchema,
  type AgentsChangePreviewParameters,
  type AgentsChangePreviewResult,
  agentsChangePreviewResultSchema,
  type AgentsDetectResult,
  agentsDetectResultSchema,
  type AgentsListParameters,
  type AgentsListResult,
  agentsListResultSchema,
  type AgentsShowParameters,
  type AgentsShowResult,
  agentsShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { AgentsClient } from "./agents.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The Agent response did not match the request.",
    );
};

/** Equal values with any key order, so a trimmed echo still matches. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, nested: unknown) =>
    typeof nested !== "object" || nested === null || Array.isArray(nested)
      ? nested
      : Object.fromEntries(
          Object.entries(nested).toSorted(([left], [right]) =>
            left.localeCompare(right),
          ),
        ),
  );

const sameChange = (echo: AgentChange, sent: AgentChange): boolean =>
  canonical(echo) === canonical(agentChangeSchema.parse(sent));

const parseList = (value: unknown, input: AgentsListParameters) => {
  const result: AgentsListResult = agentsListResultSchema.parse(value);
  requireMatch(
    result.items.length <= input.limit &&
      result.items.every(
        (agent) =>
          agent.projectId === input.projectId &&
          (input.state === undefined || agent.state === input.state),
      ),
  );
  return result;
};

const parseShow = (value: unknown, input: AgentsShowParameters) => {
  const result: AgentsShowResult = agentsShowResultSchema.parse(value);
  requireMatch(
    result.agent.id === input.agentId &&
      (input.revision === undefined ||
        result.agent.revision === input.revision),
  );
  return result;
};

const parsePreview = (
  value: unknown,
  input: AgentsChangePreviewParameters,
): AgentsChangePreviewResult => {
  const result = agentsChangePreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      sameChange(result.change, input.change),
  );
  return result;
};

/** The confirmed Agent carries the spec and revision the change asked for. */
const confirmMatches = (
  result: AgentsChangeConfirmResult,
  change: AgentChange,
): boolean => {
  if (result.kind !== change.kind) return false;
  if (change.kind === "create")
    return (
      result.agent.projectId === change.projectId &&
      canonical(result.agent.spec) === canonical(change.spec)
    );
  return (
    result.agent.id === change.agentId &&
    BigInt(result.agent.revision) === BigInt(change.expectedRevision) + 1n &&
    (change.kind === "disable" ||
      canonical(result.agent.spec) === canonical(change.spec))
  );
};

const parseConfirm = (
  value: unknown,
  input: AgentsChangeConfirmParameters,
): AgentsChangeConfirmResult => {
  const result = agentsChangeConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.inputDigest === input.inputDigest &&
      confirmMatches(result, agentChangeSchema.parse(input.change)),
  );
  return result;
};

const makeAgentChangeOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<AgentsClient, MaiaClientError | TError>,
  "confirmAgentChange" | "previewAgentChange"
> => ({
  confirmAgentChange: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "agents.change.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewAgentChange: (parameters, options) =>
    request(
      { method: "agents.change.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
});

/** Agent definitions of a Project; a confirm with an unknown outcome reports `outcome_unknown`. */
export const makeAgentsOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<AgentsClient, MaiaClientError | TError> => ({
  ...makeAgentChangeOperations(request),
  detectAgents: (parameters, options) =>
    request(
      { method: "agents.detect", parameters },
      {
        parse: (value): AgentsDetectResult =>
          agentsDetectResultSchema.parse(value),
      },
      options,
    ),
  listAgents: (parameters, options) =>
    request(
      { method: "agents.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  showAgent: (parameters, options) =>
    request(
      { method: "agents.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});
