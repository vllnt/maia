import type {
  SessionCreateParameters,
  SessionCreateResult,
  SessionEventsListResult,
  SessionInboxAckResult,
  SessionInboxCheckResult,
  SessionListResult,
  SessionMessageSendResult,
  SessionObserveResult,
  SessionResumeResult,
  SessionShowResult,
  SessionSpawnResult,
  SessionStartResult,
  SessionStopResult,
} from "@maiaos/sdk";
import {
  sessionCreateParametersSchema,
  sessionEventsListParametersSchema,
  sessionInboxAckParametersSchema,
  sessionInboxCheckParametersSchema,
  sessionListParametersSchema,
  sessionMessageSendParametersSchema,
  sessionObserveParametersSchema,
  sessionResumeParametersSchema,
  sessionShowParametersSchema,
  sessionSpawnParametersSchema,
  sessionStartParametersSchema,
  sessionStopParametersSchema,
} from "@maiaos/sdk";

import {
  type CliNodeOperations,
  type CliNodeResult,
  makeCliNodeOperations,
  newCliIdentifier,
} from "../local-node/client.js";

import { makeAgentPermissionCliClient } from "./agent-permission.js";
import { makeRelocateClient } from "./relocate-client.js";

export type CreateSessionInput = {
  readonly commandId?: string;
  readonly connectionId?: string;
  readonly definitionRef?: SessionCreateParameters["definitionRef"];
  /** The Node picks the account with the most usage left for this kind. */
  readonly executor?: SessionCreateParameters["executor"];
  readonly workspaceId: string;
};

export type SpawnSessionInput = {
  readonly commandId?: string;
  readonly harness: "maia-agent" | "pi";
  readonly parentSessionId: string;
  readonly workspaceId: string;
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

export type AcknowledgeAttachedSessionDeliveryInput = {
  readonly commandId?: string;
  readonly deliveryId: string;
  readonly expectedMailboxRevision: string;
};

// eslint-disable-next-line max-lines-per-function -- Mechanical binding keeps every Node operation on one explicit invocation connector.
export const makeSessionClient = (node: CliNodeOperations) => {
  const createSession = (
    input: CreateSessionInput,
  ): Promise<CliNodeResult<SessionCreateResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      {
        commandId,
        ...(input.connectionId === undefined
          ? {}
          : { connectionId: input.connectionId }),
        expectedRevision: "0",
        ...(input.definitionRef === undefined
          ? {}
          : { definitionRef: input.definitionRef }),
        ...(input.executor === undefined ? {} : { executor: input.executor }),
        workspaceId: input.workspaceId,
      },
      sessionCreateParametersSchema,
      (client, parameters, options) =>
        client.createSession(parameters, options),
      { commandId },
    );
  };

  const listSessions = (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly projectId: string;
  }): Promise<CliNodeResult<SessionListResult>> => {
    return node.runValidatedNodeOperation(
      input,
      sessionListParametersSchema,
      (client, parameters, options) => client.listSessions(parameters, options),
    );
  };

  const showSession = (
    sessionId: string,
  ): Promise<CliNodeResult<SessionShowResult>> => {
    return node.runValidatedNodeOperation(
      { sessionId },
      sessionShowParametersSchema,
      (client, parameters, options) => client.showSession(parameters, options),
    );
  };

  const observeSessions = (input: {
    readonly sessionIds?: readonly string[];
    readonly stallAfterSeconds?: number;
  }): Promise<CliNodeResult<SessionObserveResult>> =>
    node.runValidatedNodeOperation(
      input,
      sessionObserveParametersSchema,
      (client, parameters, options) =>
        client.observeSessions(parameters, options),
    );

  const listSessionEvents = (input: {
    readonly afterSessionCursor: string;
    readonly limit: number;
    readonly sessionId: string;
  }): Promise<CliNodeResult<SessionEventsListResult>> => {
    return node.runValidatedNodeOperation(
      input,
      sessionEventsListParametersSchema,
      (client, parameters, options) =>
        client.listSessionEvents(parameters, options),
    );
  };

  const sendAttachedSessionMessage = (
    input: SendAttachedSessionMessageInput,
  ): Promise<CliNodeResult<SessionMessageSendResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    const parameters = sessionMessageSendParametersSchema.parse({
      ...input,
      commandId,
    });
    return node.runDiscoveryOperation(async (options) => {
      const { sendAttachedSessionMessage } = await import("@maiaos/sdk/node");
      return sendAttachedSessionMessage(parameters, options);
    });
  };

  const checkAttachedSessionInbox = (input: {
    readonly limit?: number;
  }): Promise<CliNodeResult<SessionInboxCheckResult>> => {
    const parameters = sessionInboxCheckParametersSchema.parse(input);
    return node.runDiscoveryOperation(async (options) => {
      const { checkAttachedSessionInbox } = await import("@maiaos/sdk/node");
      return checkAttachedSessionInbox(parameters, options);
    });
  };

  const acknowledgeAttachedSessionDelivery = (
    input: AcknowledgeAttachedSessionDeliveryInput,
  ): Promise<CliNodeResult<SessionInboxAckResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    const parameters = sessionInboxAckParametersSchema.parse({
      ...input,
      commandId,
    });
    return node.runDiscoveryOperation(async (options) => {
      const { acknowledgeAttachedSessionDelivery } =
        await import("@maiaos/sdk/node");
      return acknowledgeAttachedSessionDelivery(parameters, options);
    });
  };

  const spawnSession = (
    input: SpawnSessionInput,
  ): Promise<CliNodeResult<SessionSpawnResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      {
        commandId,
        expectedRevision: "0",
        harness: input.harness,
        parentSessionId: input.parentSessionId,
        workspaceId: input.workspaceId,
      },
      sessionSpawnParametersSchema,
      (client, parameters, options) => client.spawnSession(parameters, options),
      { commandId },
    );
  };

  const startSession = (
    input: StartSessionInput,
  ): Promise<CliNodeResult<SessionStartResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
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

  const stopSession = (
    input: StartSessionInput,
  ): Promise<CliNodeResult<SessionStopResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      {
        commandId,
        expectedRevision: input.expectedRevision,
        sessionId: input.sessionId,
      },
      sessionStopParametersSchema,
      (client, parameters, options) => client.stopSession(parameters, options),
      { commandId },
    );
  };

  const resumeSession = (
    input: StartSessionInput,
  ): Promise<CliNodeResult<SessionResumeResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
    return node.runValidatedNodeOperation(
      {
        commandId,
        expectedRevision: input.expectedRevision,
        sessionId: input.sessionId,
      },
      sessionResumeParametersSchema,
      (client, parameters, options) =>
        client.resumeSession(parameters, options),
      { commandId },
    );
  };

  return {
    acknowledgeAttachedSessionDelivery,
    checkAttachedSessionInbox,
    createSession,
    listSessionEvents,
    listSessions,
    observeSessions,
    resumeSession,
    sendAttachedSessionMessage,
    showSession,
    spawnSession,
    startSession,
    stopSession,
    ...makeRelocateClient(node),
    ...makeAgentPermissionCliClient(node),
  };
};

export const {
  acknowledgeAttachedSessionDelivery,
  checkAttachedSessionInbox,
  createSession,
  listSessionEvents,
  listSessions,
  observeSessions,
  resumeSession,
  sendAttachedSessionMessage,
  showSession,
  spawnSession,
  startSession,
  stopSession,
} = makeSessionClient(makeCliNodeOperations());

export {
  applyExecutionRelocation,
  planExecutionRelocation,
  reconcileExecutionRelocation,
  showExecutionRelocation,
} from "./relocate-client.js";
