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
  SessionResumeResult,
  SessionShowResult,
  SessionStartResult,
  SessionStopResult,
  SessionWaitResult,
  SupervisedResumeClaim,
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
  sessionStartParametersSchema,
  sessionStopParametersSchema,
  sessionWaitParametersSchema,
} from "@maiaos/sdk";
import type * as NodeEffect from "@maiaos/sdk/node/effect";
import type {
  LocalNodeEffectClient,
  SessionCreationEffectClient,
} from "@maiaos/sdk/node/effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { makeRelocateClient } from "../execution/index.js";
import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
  nodeAnswerOf,
  repeatBoundedWait,
} from "../local-node/index.js";

import { makeAgentPermissionCliClient } from "./agent-permission.js";
import { makeAttachClient } from "./attach-client.js";
import { makeSessionBackgroundClient } from "./background/index.js";
import { makeCodingSessionClient } from "./coding-client.js";
import { toWorktreeRequest } from "./creation/index.js";
import { makeSessionBranchingClient } from "./fork/index.js";
import { makeSessionMarksClient } from "./marks/index.js";
import { makeSessionNavigationClient } from "./search/index.js";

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
  /** The Session's first goal and its definition of done, set with the Session. */
  readonly goal?: SessionCreateParameters["goal"];
  /** Opts the Session out of the Maia sandbox (D-198): it runs as the Node's user in an existing `cwd`. */
  readonly hostAuthority?: SessionCreateParameters["hostAuthority"];
  /** Up to 8 owner/lane/goal labels, shown in every Session list. */
  readonly labels?: SessionCreateParameters["labels"];
  /** Registered MCP servers a Claude Code or Codex Session launches with; the Agent's otherwise. */
  readonly mcpServers?: SessionCreateParameters["mcpServers"];
  /** The Session's model: one the gateway serves, or one the executor's CLI accepts. */
  readonly model?: string;
  /** The vendor permission mode or approval policy of a host-authority Session. */
  readonly permission?: SessionCreateParameters["permission"];
  /** What the Session's own credential reaches; without it the Node picks the role (D-480). */
  readonly role?: SessionCreateParameters["role"];
  /** Otherwise the Session takes the first line of its first turn. */
  readonly title?: string;
  /** The tool groups the Session starts with, beside `core`; the Agent's otherwise. The protocol schema checks each. */
  readonly tools?: SessionCreateParameters["tools"];
  /** Each ended turn of a child queues one turn on this Session naming the child, the turn and its state (SELF-3). */
  readonly wakeOnChildSettle?: SessionCreateParameters["wakeOnChildSettle"];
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

/** A resume carries the parent claim of a stopped or failed child (D-336), as the SDK's supervised path alone makes it. */
export type ResumeSessionInput = StartSessionInput & {
  readonly parent?: SupervisedResumeClaim;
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

/**
 * The SDK's batch keeps a refused step's code and drops the Node's words,
 * which name the fix (SELF-FU1). This client of the batch keeps them, by the
 * command ID of each create, start and send.
 */
const keepingWords = (
  client: LocalNodeEffectClient,
  said: Map<string, string>,
): SessionCreationEffectClient => {
  const keep = <TValue, TError>(
    commandId: string,
    step: Effect.Effect<TValue, TError>,
  ) =>
    Effect.tapError(step, (error) =>
      Effect.sync(() => {
        const answer = nodeAnswerOf(error);
        if (answer !== undefined) said.set(commandId, answer.message);
      }),
    );
  return {
    createSession: (parameters, options) =>
      keep(parameters.commandId, client.createSession(parameters, options)),
    getReceipt: (parameters, options) => client.getReceipt(parameters, options),
    listWorkspaces: (parameters, options) =>
      client.listWorkspaces(parameters, options),
    sendTurn: (parameters, options) =>
      keep(parameters.commandId, client.sendTurn(parameters, options)),
    showSession: (parameters, options) =>
      client.showSession(parameters, options),
    startSession: (parameters, options) =>
      keep(parameters.commandId, client.startSession(parameters, options)),
  };
};

/** A refused outcome with the words the Node gave for its step, as `operationError` keeps them. */
const withWords = (
  outcome: SessionCreationOutcome,
  said: ReadonlyMap<string, string>,
): SessionCreationOutcome => {
  const { error } = outcome;
  const message =
    error?.message === undefined && error?.commandId !== undefined
      ? said.get(error.commandId)
      : undefined;
  return error === undefined || message === undefined
    ? outcome
    : { ...outcome, error: { ...error, message } };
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
