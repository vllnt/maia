import type {
  AgentsChangeConfirmParameters,
  AgentsChangeConfirmResult,
  AgentsChangePreviewParameters,
  AgentsChangePreviewResult,
  AgentsDetectParameters,
  AgentsDetectResult,
  AgentsListParameters,
  AgentsListResult,
  AgentsShowParameters,
  AgentsShowResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeAgentsOperations } from "./effect.js";

export type AgentsClient = {
  readonly confirmAgentChange: (
    parameters: AgentsChangeConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<AgentsChangeConfirmResult>;
  readonly detectAgents: (
    parameters: AgentsDetectParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<AgentsDetectResult>;
  readonly listAgents: (
    parameters: AgentsListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<AgentsListResult>;
  readonly previewAgentChange: (
    parameters: AgentsChangePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<AgentsChangePreviewResult>;
  readonly showAgent: (
    parameters: AgentsShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<AgentsShowResult>;
};

export const makeAgentsClient = (request: LocalNodeRequester): AgentsClient =>
  toPromiseClient<AgentsClient>(
    makeAgentsOperations(fromPromiseRequester(request)),
  );

export {
  AGENT_AGGREGATE_TYPE,
  type AgentChange,
  agentChangeSchema,
  type AgentRecord,
  type AgentsChangeConfirmParameters,
  agentsChangeConfirmParametersSchema,
  type AgentsChangeConfirmResult,
  type AgentsChangePreviewParameters,
  agentsChangePreviewParametersSchema,
  type AgentsChangePreviewResult,
  type AgentsDetectParameters,
  agentsDetectParametersSchema,
  type AgentsDetectResult,
  type AgentsListParameters,
  agentsListParametersSchema,
  type AgentsListResult,
  type AgentSpec,
  agentSpecSchema,
  type AgentsShowParameters,
  agentsShowParametersSchema,
  type AgentsShowResult,
  MAX_AGENT_PAGE_SIZE,
} from "@maiaos/protocol";
