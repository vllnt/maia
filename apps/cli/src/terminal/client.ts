import type {
  LiveTerminalCloseParameters,
  LiveTerminalCloseResult,
  LiveTerminalControllerAcquireParameters,
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerReleaseParameters,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRequestParameters,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowParameters,
  LiveTerminalControllerRequestShowResult,
  LiveTerminalResizeParameters,
  LiveTerminalResizeResult,
  LiveTerminalSignalParameters,
  LiveTerminalSignalResult,
  LiveTerminalWriteParameters,
  LiveTerminalWriteResult,
  TerminalCreateResult,
  TerminalEventsListResult,
  TerminalListResult,
  TerminalReadResult,
  TerminalShowResult,
} from "@maiaos/sdk";
import {
  liveTerminalCloseParametersSchema,
  liveTerminalControllerAcquireParametersSchema,
  liveTerminalControllerReleaseParametersSchema,
  liveTerminalControllerRequestParametersSchema,
  liveTerminalControllerRequestShowParametersSchema,
  liveTerminalResizeParametersSchema,
  liveTerminalSignalParametersSchema,
  liveTerminalWriteParametersSchema,
  terminalCreateParametersSchema,
  terminalEventsListParametersSchema,
  terminalListParametersSchema,
  terminalReadParametersSchema,
  terminalShowParametersSchema,
} from "@maiaos/sdk";

import {
  type CliNodeResult,
  newCliIdentifier,
  runValidatedNodeOperation,
} from "../local-node/client.js";

export type CreateTerminalInput =
  | {
      readonly columns: number;
      readonly commandId?: string;
      readonly interactive: true;
      readonly rows: number;
      readonly workspaceId: string;
    }
  | {
      readonly commandId?: string;
      readonly interactive?: false;
      readonly workspaceId: string;
    };

export const createTerminal = (
  input: CreateTerminalInput,
): Promise<CliNodeResult<TerminalCreateResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation(
    input.interactive === true
      ? {
          columns: input.columns,
          commandId,
          expectedRevision: "0",
          mode: "interactive",
          rows: input.rows,
          workspaceId: input.workspaceId,
        }
      : {
          commandId,
          expectedRevision: "0",
          workspaceId: input.workspaceId,
        },
    terminalCreateParametersSchema,
    (client, parameters, options) => client.createTerminal(parameters, options),
    { commandId },
  );
};

type OptionalCommandId<TParameters extends { readonly commandId: string }> =
  Omit<TParameters, "commandId"> & { readonly commandId?: string };

const runValidatedTerminalMutation = <
  TParameters extends { readonly commandId: string },
  TResult,
>(
  input: OptionalCommandId<TParameters>,
  schema: Parameters<typeof runValidatedNodeOperation<TParameters, TResult>>[1],
  operation: Parameters<
    typeof runValidatedNodeOperation<TParameters, TResult>
  >[2],
): Promise<CliNodeResult<TResult>> => {
  const commandId = input.commandId ?? newCliIdentifier("command");
  return runValidatedNodeOperation({ ...input, commandId }, schema, operation, {
    commandId,
  });
};

export const requestTerminalController = (
  input: OptionalCommandId<LiveTerminalControllerRequestParameters>,
): Promise<CliNodeResult<LiveTerminalControllerRequestResult>> =>
  runValidatedTerminalMutation(
    input,
    liveTerminalControllerRequestParametersSchema,
    (client, parameters, options) =>
      client.requestTerminalController(parameters, options),
  );

export const showTerminalControllerRequest = (
  input: LiveTerminalControllerRequestShowParameters,
): Promise<CliNodeResult<LiveTerminalControllerRequestShowResult>> => {
  return runValidatedNodeOperation(
    input,
    liveTerminalControllerRequestShowParametersSchema,
    (client, parameters, options) =>
      client.showTerminalControllerRequest(parameters, options),
  );
};

export const acquireTerminalController = (
  input: OptionalCommandId<LiveTerminalControllerAcquireParameters>,
): Promise<CliNodeResult<LiveTerminalControllerAcquireResult>> =>
  runValidatedTerminalMutation(
    input,
    liveTerminalControllerAcquireParametersSchema,
    (client, parameters, options) =>
      client.acquireTerminalController(parameters, options),
  );

export const releaseTerminalController = (
  input: OptionalCommandId<LiveTerminalControllerReleaseParameters>,
): Promise<CliNodeResult<LiveTerminalControllerReleaseResult>> =>
  runValidatedTerminalMutation(
    input,
    liveTerminalControllerReleaseParametersSchema,
    (client, parameters, options) =>
      client.releaseTerminalController(parameters, options),
  );

export const writeTerminalInput = (
  input: OptionalCommandId<LiveTerminalWriteParameters>,
): Promise<CliNodeResult<LiveTerminalWriteResult>> =>
  runValidatedTerminalMutation(
    input,
    liveTerminalWriteParametersSchema,
    (client, parameters, options) =>
      client.writeTerminalInput(parameters, options),
  );

export const resizeTerminal = (
  input: OptionalCommandId<LiveTerminalResizeParameters>,
): Promise<CliNodeResult<LiveTerminalResizeResult>> =>
  runValidatedTerminalMutation(
    input,
    liveTerminalResizeParametersSchema,
    (client, parameters, options) => client.resizeTerminal(parameters, options),
  );

export const signalTerminal = (
  input: OptionalCommandId<LiveTerminalSignalParameters>,
): Promise<CliNodeResult<LiveTerminalSignalResult>> =>
  runValidatedTerminalMutation(
    input,
    liveTerminalSignalParametersSchema,
    (client, parameters, options) => client.signalTerminal(parameters, options),
  );

export const closeTerminal = (
  input: OptionalCommandId<LiveTerminalCloseParameters>,
): Promise<CliNodeResult<LiveTerminalCloseResult>> =>
  runValidatedTerminalMutation(
    input,
    liveTerminalCloseParametersSchema,
    (client, parameters, options) => client.closeTerminal(parameters, options),
  );

export const listTerminals = (input: {
  readonly afterCursor: string;
  readonly limit: number;
  readonly workspaceId: string;
}): Promise<CliNodeResult<TerminalListResult>> => {
  return runValidatedNodeOperation(
    input,
    terminalListParametersSchema,
    (client, parameters, options) => client.listTerminals(parameters, options),
  );
};

export const showTerminal = (
  terminalId: string,
): Promise<CliNodeResult<TerminalShowResult>> => {
  return runValidatedNodeOperation(
    { terminalId },
    terminalShowParametersSchema,
    (client, parameters, options) => client.showTerminal(parameters, options),
  );
};

export const listTerminalEvents = (input: {
  readonly afterTerminalCursor: string;
  readonly limit: number;
  readonly terminalId: string;
}): Promise<CliNodeResult<TerminalEventsListResult>> => {
  return runValidatedNodeOperation(
    input,
    terminalEventsListParametersSchema,
    (client, parameters, options) =>
      client.listTerminalEvents(parameters, options),
  );
};

export const readTerminal = (input: {
  readonly afterChunkCursor: string;
  readonly limit: number;
  readonly terminalId: string;
}): Promise<CliNodeResult<TerminalReadResult>> => {
  return runValidatedNodeOperation(
    input,
    terminalReadParametersSchema,
    (client, parameters, options) => client.readTerminal(parameters, options),
  );
};
