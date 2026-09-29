import type {
  TurnInterruptResult,
  TurnSendResult,
  TurnShowResult,
  TurnWaitParameters,
  TurnWaitResult,
} from "@maiaos/sdk";
import {
  MAX_TURN_WAIT_MILLISECONDS,
  turnInterruptParametersSchema,
  turnSendParametersSchema,
  turnShowParametersSchema,
  turnWaitParametersSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type CliNodeOperations,
  type CliNodeResult,
  makeCliNodeOperations,
  newCliIdentifier,
} from "../local-node/client.js";

export type InterruptTurnInput = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly turnId: string;
};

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
  ): Promise<CliNodeResult<TurnInterruptResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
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
  };

  const sendTurn = (
    input: SendTurnInput,
  ): Promise<CliNodeResult<TurnSendResult>> => {
    const commandId = input.commandId ?? newCliIdentifier("command");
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
  };

  const showTurn = (turnId: string): Promise<CliNodeResult<TurnShowResult>> =>
    node.runValidatedNodeOperation(
      { turnId },
      turnShowParametersSchema,
      (client, parameters, options) => client.showTurn(parameters, options),
    );

  const waitTurnsOnce = (
    parameters: TurnWaitParameters,
  ): Promise<CliNodeResult<TurnWaitResult>> =>
    node.runValidatedNodeOperation(
      parameters,
      turnWaitParametersSchema,
      (client, validated, options) => client.waitTurns(validated, options),
    );

  /** Repeats bounded Node waits until the turns settle or the budget ends. */
  const waitWithin = (
    input: WaitTurnsInput,
  ): Effect.Effect<CliNodeResult<TurnWaitResult>> =>
    Effect.gen(function* () {
      const waitMilliseconds = Math.min(
        MAX_TURN_WAIT_MILLISECONDS,
        input.timeoutMilliseconds,
      );
      const result = yield* Effect.promise(() =>
        waitTurnsOnce({
          mode: input.mode,
          turnIds: input.turnIds,
          waitMilliseconds,
        }),
      );
      const remaining = input.timeoutMilliseconds - waitMilliseconds;
      if (!result.ok || result.value.satisfied || remaining <= 0) return result;
      return yield* waitWithin({ ...input, timeoutMilliseconds: remaining });
    });

  const waitTurns = (
    input: WaitTurnsInput,
  ): Promise<CliNodeResult<TurnWaitResult>> =>
    Effect.runPromise(waitWithin(input));

  return { interruptTurn, sendTurn, showTurn, waitTurns };
};

export const { interruptTurn, sendTurn, showTurn, waitTurns } = makeTurnClient(
  makeCliNodeOperations(),
);
