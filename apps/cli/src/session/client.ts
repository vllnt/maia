import {
  MAX_SESSION_WAIT_MILLISECONDS,
  type Session,
  sessionCreateParametersSchema,
  type SessionCreateResult,
  type SessionCreationInput,
  type SessionCreationOutcome,
  type SessionCreationPlan,
  sessionEventsListParametersSchema,
  type SessionEventsListResult,
  sessionInboxAckParametersSchema,
  type SessionInboxAckResult,
  sessionInboxCheckParametersSchema,
  type SessionInboxCheckResult,
  sessionListParametersSchema,
  type SessionListResult,
  sessionMessageSendParametersSchema,
  type SessionMessageSendResult,
  sessionObserveParametersSchema,
  type SessionObserveResult,
  sessionResumeParametersSchema,
  type SessionResumeResult,
  sessionShowParametersSchema,
  type SessionShowResult,
  sessionStartParametersSchema,
  type SessionStartResult,
  sessionStopParametersSchema,
  type SessionStopResult,
  sessionWaitParametersSchema,
  type SessionWaitResult,
} from "@maiaos/sdk";
import type * as NodeEffect from "@maiaos/sdk/node/effect";
import type { LocalNodeEffectClient } from "@maiaos/sdk/node/effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { makeRelocateClient } from "../execution/index.js";
import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
  repeatBoundedWait,
} from "../local-node/index.js";

import { makeAgentPermissionCliClient } from "./agent-permission.js";
import { makeAttachClient } from "./attach/index.js";
import { makeSessionBackgroundClient } from "./background/index.js";
import {
  type AcknowledgeAttachedSessionDeliveryInput,
  type CreateSessionInput,
  keepingWords,
  type ListSessionsInput,
  type ResumeSessionInput,
  type SendAttachedSessionMessageInput,
  type StartSessionInput,
  type WaitSessionInput,
  withWords,
} from "./client/index.js";
import { makeCodingSessionClient } from "./coding/index.js";
import { toWorktreeRequest } from "./creation/index.js";
import { makeSessionBranchingClient } from "./fork/index.js";
import { makeSessionMarksClient } from "./marks/index.js";
import { makeSessionNavigationClient } from "./search/index.js";

// eslint-disable-next-line max-lines-per-function -- Mechanical binding keeps every Node operation on one explicit invocation connector.
export const makeSessionClient = (node: CliNodeOperations) => {
  const createSession = (
    input: CreateSessionInput,
  ): CliNodeEffect<SessionCreateResult> => {
    const {
      baseRef,
      branch,
      commandId: requestedCommandId,
      ...selection
    } = input;
    return Effect.flatMap(
      commandIdentifier(requestedCommandId),
      (commandId) => {
        return node.runValidatedNodeOperation(
          {
            ...selection,
            commandId,
            expectedRevision: "0",
            ...toWorktreeRequest({ baseRef, branch }),
          },
          sessionCreateParametersSchema,
          (client, parameters, options) =>
            client.createSession(parameters, options),
          { commandId },
        );
      },
    );
  };

  const listSessions = (
    input: ListSessionsInput,
  ): CliNodeEffect<SessionListResult> => {
    return node.runValidatedNodeOperation(
      input,
      sessionListParametersSchema,
      (client, parameters, options) => client.listSessions(parameters, options),
    );
  };

  const showSession = (
    sessionId: string,
    includeWorktreePath?: true,
    includeContextBreakdown?: true,
  ): CliNodeEffect<SessionShowResult> =>
    node.runValidatedNodeOperation(
      {
        ...(includeContextBreakdown ? { includeContextBreakdown } : {}),
        ...(includeWorktreePath ? { includeWorktreePath } : {}),
        sessionId,
      },
      sessionShowParametersSchema,
      (client, parameters, options) => client.showSession(parameters, options),
    );

  const waitSessionOnce = (
    parameters: Pick<
      WaitSessionInput,
      "activities" | "sessionId" | "states"
    > & {
      readonly waitMilliseconds: number;
    },
  ): CliNodeEffect<SessionWaitResult> =>
    node.runValidatedNodeOperation(
      parameters,
      sessionWaitParametersSchema,
      (client, validated, options) => client.waitSession(validated, options),
    );

  /** Repeats bounded Node waits until the Session is in one of the states or activities or the budget ends. */
  const waitSession = (
    input: WaitSessionInput,
  ): CliNodeEffect<SessionWaitResult> =>
    repeatBoundedWait({
      maxRequestMilliseconds: MAX_SESSION_WAIT_MILLISECONDS,
      once: (waitMilliseconds) =>
        waitSessionOnce({
          ...(input.activities === undefined
            ? {}
            : { activities: input.activities }),
          sessionId: input.sessionId,
          ...(input.states === undefined ? {} : { states: input.states }),
          waitMilliseconds,
        }),
      satisfied: (value) => value.satisfied,
      timeoutMilliseconds: input.timeoutMilliseconds,
    });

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
    input: ResumeSessionInput,
  ): CliNodeEffect<SessionResumeResult> => {
    // The claim as the supervised path marked it: the schema checks its shape, and the SDK client takes no other.
    // The call below sends this one, not the schema's validated copy, on purpose: validation returns a plain claim without the mark, and the schema changes no field of it.
    const supervised =
      input.parent === undefined ? {} : { parent: input.parent };
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      return node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: input.expectedRevision,
          sessionId: input.sessionId,
          ...supervised,
        },
        sessionResumeParametersSchema,
        (client, { parent: _checked, ...parameters }, options) =>
          client.resumeSession({ ...parameters, ...supervised }, options),
        { commandId },
      );
    });
  };

  /** Runs an SDK Effect operation that draws IDs from the command's SecureRandom service. */
  const withSdk = <TValue>(
    operation: (
      sdk: typeof NodeEffect,
      client: LocalNodeEffectClient,
    ) => Effect.Effect<TValue, unknown, SecureRandom.SecureRandom>,
  ): CliNodeEffect<TValue> =>
    Effect.flatMap(SecureRandom.SecureRandom, (crypto) =>
      node.runNodeClientOperation((client) =>
        Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
          Effect.flatMap((sdk) => operation(sdk, client)),
          Effect.provideService(SecureRandom.SecureRandom, crypto),
        ),
      ),
    );

  const planSessions = (
    input: SessionCreationInput,
  ): CliNodeEffect<SessionCreationPlan> =>
    withSdk((sdk, client) => sdk.planSessionCreationEffect(client, input));

  const runSessions = (
    plan: SessionCreationPlan,
    options?: { readonly until?: "created" },
  ): CliNodeEffect<readonly SessionCreationOutcome[]> =>
    withSdk((sdk, client) => {
      const said = new Map<string, string>();
      return Effect.map(
        sdk.createSessionsEffect(keepingWords(client, said), plan, options),
        (outcomes) => outcomes.map((outcome) => withWords(outcome, said)),
      );
    });

  const awaitSessionRunning = (input: {
    readonly deadlineMilliseconds: number;
    readonly sessionId: string;
  }): CliNodeEffect<Session> =>
    withSdk((sdk, client) =>
      sdk.awaitSessionRunningEffect(
        client,
        input.sessionId,
        input.deadlineMilliseconds,
      ),
    );

  return {
    acknowledgeAttachedSessionDelivery,
    awaitSessionRunning,
    checkAttachedSessionInbox,
    createSession,
    listSessionEvents,
    listSessions,
    observeSessions,
    planSessions,
    resumeSession,
    runSessions,
    sendAttachedSessionMessage,
    showSession,
    startSession,
    stopSession,
    waitSession,
    ...makeRelocateClient(node),
    ...makeAgentPermissionCliClient(node),
    ...makeCodingSessionClient(node),
    ...makeSessionMarksClient(node),
    ...makeSessionBranchingClient(node),
    ...makeSessionBackgroundClient(node),
    ...makeSessionNavigationClient(node),
    ...makeAttachClient(node),
  };
};
