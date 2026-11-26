import type {
  Session,
  SessionCreateParameters,
  SessionCreateResult,
  SessionCreationInput,
  SessionCreationOutcome,
  SessionCreationPlan,
  SessionEventsListResult,
  SessionInboxAckResult,
  SessionInboxCheckResult,
  SessionListParameters,
  SessionListResult,
  SessionMessageSendResult,
  SessionObserveResult,
  SessionResumeParameters,
  SessionResumeResult,
  SessionShowResult,
  SessionSpawnParameters,
  SessionSpawnResult,
  SessionStartResult,
  SessionStopResult,
  SessionWaitResult,
} from "@maiaos/sdk";
import {
  MAX_SESSION_WAIT_MILLISECONDS,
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
  sessionWaitParametersSchema,
} from "@maiaos/sdk";
import type * as NodeEffect from "@maiaos/sdk/node/effect";
import type { LocalNodeEffectClient } from "@maiaos/sdk/node/effect";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";

import { makeRelocateClient } from "../execution/index.js";
import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
  repeatBoundedWait,
} from "../local-node/index.js";

import { makeAgentPermissionCliClient } from "./agent-permission.js";
import { makeAttachClient } from "./attach-client.js";
import { makeCodingSessionClient } from "./coding-client.js";
import { toWorktreeRequest } from "./creation/index.js";

export type WaitSessionInput = {
  readonly activities?: readonly string[];
  readonly sessionId: string;
  readonly states?: readonly string[];
  readonly timeoutMilliseconds: number;
};

export type CreateSessionInput = {
  /** An Agent definition: it fixes the harness, Connection, model, effort and instruction. */
  readonly agentId?: SessionCreateParameters["agentId"];
  /** A coding Session: its own worktree from this branch, tag or commit. */
  readonly baseRef?: string;
  /** The new branch of that worktree, `maia/<name>`; the Node names it after the Workspace otherwise. */
  readonly branch?: string;
  readonly commandId?: string;
  readonly connectionId?: string;
  /** Where the Session starts, relative to the Workspace root (or its worktree) or absolute inside the root. */
  readonly cwd?: string;
  readonly definitionRef?: SessionCreateParameters["definitionRef"];
  /** The reasoning effort the vendor executor runs at; the vendor default otherwise. */
  readonly effort?: SessionCreateParameters["effort"];
  /**
   * Alone, the Node picks the account with the most usage left for this
   * kind; with a gateway connection, the executor the gateway serves.
   */
  readonly executor?: SessionCreateParameters["executor"];
  /** Opts the Session out of the Maia sandbox (D-198): it runs as the Node's user in an existing `cwd`. */
  readonly hostAuthority?: SessionCreateParameters["hostAuthority"];
  /** Up to 8 owner/lane/goal labels, shown in every Session list. */
  readonly labels?: SessionCreateParameters["labels"];
  /** A model the gateway connection serves. */
  readonly model?: string;
  /** The vendor permission mode or approval policy of a host-authority Session. */
  readonly permission?: SessionCreateParameters["permission"];
  /** What the Session's own credential reaches; the Node defaults to `worker`. */
  readonly role?: SessionCreateParameters["role"];
  /** Otherwise the Session takes the first line of its first turn. */
  readonly title?: string;
  readonly workspaceId: string;
};

type SpawnSessionInput = {
  readonly commandId?: string;
  readonly harness: SessionSpawnParameters["harness"];
  readonly parentSessionId: string;
  readonly workspaceId: string;
};

/** `session.list` parameters; the protocol schema checks each state. */
export type ListSessionsInput = Omit<SessionListParameters, "states"> & {
  readonly states?: readonly string[];
};

export type StartSessionInput = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly sessionId: string;
};

/** A resume carries the parent claim of a stopped or failed child (D-336). */
export type ResumeSessionInput = StartSessionInput &
  Pick<SessionResumeParameters, "parent">;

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

  const showSession = (sessionId: string): CliNodeEffect<SessionShowResult> => {
    return node.runValidatedNodeOperation(
      { sessionId },
      sessionShowParametersSchema,
      (client, parameters, options) => client.showSession(parameters, options),
    );
  };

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
    input: ResumeSessionInput,
  ): CliNodeEffect<SessionResumeResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      return node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: input.expectedRevision,
          sessionId: input.sessionId,
          ...(input.parent === undefined ? {} : { parent: input.parent }),
        },
        sessionResumeParametersSchema,
        (client, parameters, options) =>
          client.resumeSession(parameters, options),
        { commandId },
      );
    });
  };

  /** Runs an SDK Effect operation that draws IDs from the command's Crypto service. */
  const withSdk = <TValue>(
    operation: (
      sdk: typeof NodeEffect,
      client: LocalNodeEffectClient,
    ) => Effect.Effect<TValue, unknown, Crypto.Crypto>,
  ): CliNodeEffect<TValue> =>
    Effect.flatMap(Crypto.Crypto, (crypto) =>
      node.runNodeClientOperation((client) =>
        Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
          Effect.flatMap((sdk) => operation(sdk, client)),
          Effect.provideService(Crypto.Crypto, crypto),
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
    withSdk((sdk, client) => sdk.createSessionsEffect(client, plan, options));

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
    spawnSession,
    startSession,
    stopSession,
    waitSession,
    ...makeRelocateClient(node),
    ...makeAgentPermissionCliClient(node),
    ...makeCodingSessionClient(node),
    ...makeAttachClient(node),
  };
};
