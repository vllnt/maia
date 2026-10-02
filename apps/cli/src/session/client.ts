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
import * as Effect from "effect/Effect";

import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
} from "../local-node/index.js";

import { makeAgentPermissionCliClient } from "./agent-permission.js";
import { makeAttachClient } from "./attach-client.js";
import { makeCodingSessionClient } from "./coding-client.js";
import { makeRelocateClient } from "./relocate-client.js";

export type CreateSessionInput = {
  /** A coding Session: its own worktree from this branch, tag or commit. */
  readonly baseRef?: string;
  readonly commandId?: string;
  readonly connectionId?: string;
  readonly definitionRef?: SessionCreateParameters["definitionRef"];
  /**
   * Alone, the Node picks the account with the most usage left for this
   * kind; with a gateway connection, the executor the gateway serves.
   */
  readonly executor?: SessionCreateParameters["executor"];
  /** A model the gateway connection serves. */
  readonly model?: string;
  /** What the Session's own credential reaches; the Node defaults to `worker`. */
  readonly role?: SessionCreateParameters["role"];
  readonly workspaceId: string;
};

type SpawnSessionInput = {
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

type SendAttachedSessionMessageInput = {
  readonly body: string;
  readonly commandId?: string;
  readonly recipientSessionId: string;
  readonly subject: string;
};

type AcknowledgeAttachedSessionDeliveryInput = {
  readonly commandId?: string;
  readonly deliveryId: string;
  readonly expectedMailboxRevision: string;
};

// eslint-disable-next-line max-lines-per-function -- Mechanical binding keeps every Node operation on one explicit invocation connector.
export const makeSessionClient = (node: CliNodeOperations) => {
  const createSession = (
    input: CreateSessionInput,
  ): CliNodeEffect<SessionCreateResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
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
          ...(input.model === undefined ? {} : { model: input.model }),
          ...(input.role === undefined ? {} : { role: input.role }),
          workspaceId: input.workspaceId,
          ...(input.baseRef === undefined
            ? {}
            : { worktree: { baseRef: input.baseRef } }),
        },
        sessionCreateParametersSchema,
        (client, parameters, options) =>
          client.createSession(parameters, options),
        { commandId },
      );
    });
  };

  const listSessions = (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly projectId: string;
  }): CliNodeEffect<SessionListResult> => {
    return node.runValidatedNodeOperation(
      input,
      sessionListParametersSchema,
      (client, parameters, options) => client.listSessions(parameters, options),
    );
  };

  const showSession = (sessionId: string): CliNodeEffect<SessionShowResult> => {
    return node.runValidatedNodeOperation(
      { sessionId },
      sessionShowParametersSchema,
      (client, parameters, options) => client.showSession(parameters, options),
    );
  };

  const observeSessions = (input: {
    readonly sessionIds?: readonly string[];
    readonly stallAfterSeconds?: number;
  }): CliNodeEffect<SessionObserveResult> =>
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
  }): CliNodeEffect<SessionEventsListResult> => {
    return node.runValidatedNodeOperation(
      input,
      sessionEventsListParametersSchema,
      (client, parameters, options) =>
        client.listSessionEvents(parameters, options),
    );
  };

  const sendAttachedSessionMessage = (
    input: SendAttachedSessionMessageInput,
  ): CliNodeEffect<SessionMessageSendResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      const parameters = sessionMessageSendParametersSchema.parse({
        ...input,
        commandId,
      });
      return node.runDiscoveryOperation((options) =>
        Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
          Effect.flatMap((sdk) =>
            sdk.sendAttachedSessionMessageEffect(parameters, options),
          ),
        ),
      );
    });
  };

  const checkAttachedSessionInbox = (input: {
    readonly limit?: number;
  }): CliNodeEffect<SessionInboxCheckResult> => {
    const parameters = sessionInboxCheckParametersSchema.parse(input);
    return node.runDiscoveryOperation((options) =>
      Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
        Effect.flatMap((sdk) =>
          sdk.checkAttachedSessionInboxEffect(parameters, options),
        ),
      ),
    );
  };

  const acknowledgeAttachedSessionDelivery = (
    input: AcknowledgeAttachedSessionDeliveryInput,
  ): CliNodeEffect<SessionInboxAckResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      const parameters = sessionInboxAckParametersSchema.parse({
        ...input,
        commandId,
      });
      return node.runDiscoveryOperation((options) =>
        Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
          Effect.flatMap((sdk) =>
            sdk.acknowledgeAttachedSessionDeliveryEffect(parameters, options),
          ),
        ),
      );
    });
  };

  const spawnSession = (
    input: SpawnSessionInput,
  ): CliNodeEffect<SessionSpawnResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      return node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: "0",
          harness: input.harness,
          parentSessionId: input.parentSessionId,
          workspaceId: input.workspaceId,
        },
        sessionSpawnParametersSchema,
        (client, parameters, options) =>
          client.spawnSession(parameters, options),
        { commandId },
      );
    });
  };

  const startSession = (
    input: StartSessionInput,
  ): CliNodeEffect<SessionStartResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      return node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: input.expectedRevision,
          sessionId: input.sessionId,
        },
        sessionStartParametersSchema,
        (client, parameters, options) =>
          client.startSession(parameters, options),
        { commandId },
      );
    });
  };

  const stopSession = (
    input: StartSessionInput,
  ): CliNodeEffect<SessionStopResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      return node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: input.expectedRevision,
          sessionId: input.sessionId,
        },
        sessionStopParametersSchema,
        (client, parameters, options) =>
          client.stopSession(parameters, options),
        { commandId },
      );
    });
  };

  const resumeSession = (
    input: StartSessionInput,
  ): CliNodeEffect<SessionResumeResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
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
    });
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
    ...makeCodingSessionClient(node),
    ...makeAttachClient(node),
  };
};
