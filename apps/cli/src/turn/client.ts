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
  type CliNodeResult,
  newCliIdentifier,
  runValidatedNodeOperation,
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

export const interruptTurn = (
  input: InterruptTurnInput,
): Promise<CliNodeResult<TurnInterruptResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    {
      commandId,
      expectedRevision: input.expectedRevision,
      turnId: input.turnId,
    },
    turnInterruptParametersSchema,
    (client, parameters, options) => client.interruptTurn(parameters, options),
    { commandId },
  );
};

export const sendTurn = (
  input: SendTurnInput,
): Promise<CliNodeResult<TurnSendResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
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

export const showTurn = (
  turnId: string,
): Promise<CliNodeResult<TurnShowResult>> => {
  return runValidatedNodeOperation(
    { turnId },
    turnShowParametersSchema,
    (client, parameters, options) => client.showTurn(parameters, options),
  );
};
