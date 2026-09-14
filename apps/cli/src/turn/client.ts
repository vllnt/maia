import type {
  TurnInterruptResult,
  TurnSendResult,
  TurnShowResult,
} from "@maiaos/sdk";
import {
  turnInterruptParametersSchema,
  turnSendParametersSchema,
  turnShowParametersSchema,
} from "@maiaos/sdk";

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

  return { interruptTurn, sendTurn, showTurn };
};

export const { interruptTurn, sendTurn, showTurn } = makeTurnClient(
  makeCliNodeOperations(),
);
