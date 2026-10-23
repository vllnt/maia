import type {
  TurnCancelResult,
  TurnInterruptResult,
  TurnQueueListResult,
  TurnSendResult,
  TurnShowResult,
  TurnWaitParameters,
  TurnWaitResult,
} from "@maiaos/sdk";
import {
  MAX_TURN_WAIT_MILLISECONDS,
  turnCancelParametersSchema,
  turnInterruptParametersSchema,
  turnQueueListParametersSchema,
  turnSendParametersSchema,
  turnShowParametersSchema,
  turnWaitParametersSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
} from "../../local-node/index.js";

export type InterruptTurnInput = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly turnId: string;
};

/** A cancel compares the queued turn's own revision, not its Session's. */
export type CancelTurnInput = InterruptTurnInput;

export type SendTurnInput = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly prompt: string;
  readonly sessionId: string;
};

export type WaitTurnsInput = {
  readonly mode: TurnWaitParameters["mode"];
  readonly timeoutMilliseconds: number;
  readonly turnIds: readonly string[];
};

// eslint-disable-next-line max-lines-per-function -- Mechanical binding keeps every Node operation on one explicit invocation connector.
export const makeTurnClient = (node: CliNodeOperations) => {
  const interruptTurn = (
    input: InterruptTurnInput,
  ): CliNodeEffect<TurnInterruptResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      return node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: input.expectedRevision,
          turnId: input.turnId,
        },
        turnInterruptParametersSchema,
        (client, parameters, options) =>
          client.interruptTurn(parameters, options),
        { commandId },
      );
    });
  };

  const cancelTurn = (
    input: CancelTurnInput,
  ): CliNodeEffect<TurnCancelResult> =>
    Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
      node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: input.expectedRevision,
          turnId: input.turnId,
        },
        turnCancelParametersSchema,
        (client, parameters, options) => client.cancelTurn(parameters, options),
        { commandId },
      ),
    );

  const listTurnQueue = (
    sessionId: string,
  ): CliNodeEffect<TurnQueueListResult> =>
    node.runValidatedNodeOperation(
      { sessionId },
      turnQueueListParametersSchema,
      (client, parameters, options) =>
        client.listTurnQueue(parameters, options),
    );

  const sendTurn = (input: SendTurnInput): CliNodeEffect<TurnSendResult> => {
    return Effect.flatMap(commandIdentifier(input.commandId), (commandId) => {
      return node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: input.expectedRevision,
          input: { text: input.prompt, type: "text" },
          sessionId: input.sessionId,
        },
        turnSendParametersSchema,
        (client, parameters, options) => client.sendTurn(parameters, options),
        { commandId },
      );
    });
  };

  const showTurn = (turnId: string): CliNodeEffect<TurnShowResult> =>
    node.runValidatedNodeOperation(
      { turnId },
      turnShowParametersSchema,
      (client, parameters, options) => client.showTurn(parameters, options),
    );

  const waitTurnsOnce = (
    parameters: TurnWaitParameters,
  ): CliNodeEffect<TurnWaitResult> =>
    node.runValidatedNodeOperation(
      parameters,
      turnWaitParametersSchema,
      (client, validated, options) => client.waitTurns(validated, options),
    );

  /** Repeats bounded Node waits until the turns settle or the budget ends. */
  const waitWithin = (input: WaitTurnsInput): CliNodeEffect<TurnWaitResult> =>
    Effect.gen(function* () {
      const waitMilliseconds = Math.min(
        MAX_TURN_WAIT_MILLISECONDS,
        input.timeoutMilliseconds,
      );
      const result = yield* waitTurnsOnce({
        mode: input.mode,
        turnIds: input.turnIds,
        waitMilliseconds,
      });
      const remaining = input.timeoutMilliseconds - waitMilliseconds;
      if (!result.ok || result.value.satisfied || remaining <= 0) return result;
      return yield* waitWithin({ ...input, timeoutMilliseconds: remaining });
    });

  return {
    cancelTurn,
    interruptTurn,
    listTurnQueue,
    sendTurn,
    showTurn,
    waitTurns: waitWithin,
  };
};
