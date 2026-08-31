import type {
  SessionCreateResult,
  SessionEventsListResult,
  SessionInboxAckResult,
  SessionInboxCheckResult,
  SessionListResult,
  SessionMessageSendResult,
  SessionShowResult,
  SessionStartResult,
} from "@maiaos/sdk";
import {
  sessionCreateParametersSchema,
  sessionEventsListParametersSchema,
  sessionInboxAckParametersSchema,
  sessionInboxCheckParametersSchema,
  sessionListParametersSchema,
  sessionMessageSendParametersSchema,
  sessionShowParametersSchema,
  sessionStartParametersSchema,
} from "@maiaos/sdk";
import {
  acknowledgeAttachedSessionDelivery as acknowledgeAttachedSdkDelivery,
  checkAttachedSessionInbox as checkAttachedSdkInbox,
  sendAttachedSessionMessage as sendAttachedSdkMessage,
} from "@maiaos/sdk/node";

import {
  type CliNodeResult,
  newCliIdentifier,
  resolveCliDiscoveryOptions,
  runNodeOperation,
  runValidatedNodeOperation,
} from "../local-node/client.js";

export type CreateSessionInput = {
  readonly commandId?: string;
  readonly workspaceId: string;
};

export const createSession = (
  input: CreateSessionInput,
): Promise<CliNodeResult<SessionCreateResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    {
      commandId,
      expectedRevision: "0",
      profile: "pi-rpc",
      runtime: "pi",
      workspaceId: input.workspaceId,
    },
    sessionCreateParametersSchema,
    (client, parameters, options) => client.createSession(parameters, options),
    { commandId },
  );
};

export const listSessions = (input: {
  readonly afterCursor: string;
  readonly limit: number;
  readonly projectId: string;
}): Promise<CliNodeResult<SessionListResult>> => {
  return runValidatedNodeOperation(
    input,
    sessionListParametersSchema,
    (client, parameters, options) => client.listSessions(parameters, options),
  );
};

export const showSession = (
  sessionId: string,
): Promise<CliNodeResult<SessionShowResult>> => {
  return runValidatedNodeOperation(
    { sessionId },
    sessionShowParametersSchema,
    (client, parameters, options) => client.showSession(parameters, options),
  );
};

export const listSessionEvents = (input: {
  readonly afterSessionCursor: string;
  readonly limit: number;
  readonly sessionId: string;
}): Promise<CliNodeResult<SessionEventsListResult>> => {
  return runValidatedNodeOperation(
    input,
    sessionEventsListParametersSchema,
    (client, parameters, options) =>
      client.listSessionEvents(parameters, options),
  );
};

export type StartSessionInput = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

export type SendAttachedSessionMessageInput = {
  readonly body: string;
  readonly commandId?: string;
  readonly recipientSessionId: string;
  readonly subject: string;
};

export const sendAttachedSessionMessage = (
  input: SendAttachedSessionMessageInput,
): Promise<CliNodeResult<SessionMessageSendResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  const parameters = sessionMessageSendParametersSchema.parse({
    ...input,
    commandId,
  });
  return runNodeOperation((signal) =>
    sendAttachedSdkMessage(parameters, {
      ...resolveCliDiscoveryOptions(),
      signal,
    }),
  );
};

export const checkAttachedSessionInbox = (input: {
  readonly limit?: number;
}): Promise<CliNodeResult<SessionInboxCheckResult>> => {
  const parameters = sessionInboxCheckParametersSchema.parse(input);
  return runNodeOperation((signal) =>
    checkAttachedSdkInbox(parameters, {
      ...resolveCliDiscoveryOptions(),
      signal,
    }),
  );
};

export type AcknowledgeAttachedSessionDeliveryInput = {
  readonly commandId?: string;
  readonly deliveryId: string;
  readonly expectedMailboxRevision: string;
};

export const acknowledgeAttachedSessionDelivery = (
  input: AcknowledgeAttachedSessionDeliveryInput,
): Promise<CliNodeResult<SessionInboxAckResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  const parameters = sessionInboxAckParametersSchema.parse({
    ...input,
    commandId,
  });
  return runNodeOperation((signal) =>
    acknowledgeAttachedSdkDelivery(parameters, {
      ...resolveCliDiscoveryOptions(),
      signal,
    }),
  );
};

export const startSession = (
  input: StartSessionInput,
): Promise<CliNodeResult<SessionStartResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    {
      commandId,
      expectedRevision: input.expectedRevision,
      sessionId: input.sessionId,
    },
    sessionStartParametersSchema,
    (client, parameters, options) => client.startSession(parameters, options),
    { commandId },
  );
};

export {
  applyExecutionRelocation,
  planExecutionRelocation,
  reconcileExecutionRelocation,
  showExecutionRelocation,
} from "./relocate-client.js";
