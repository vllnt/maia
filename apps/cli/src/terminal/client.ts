import type { TerminalCreateResult } from "@maiaos/sdk";
import * as Sdk from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
} from "../local-node/index.js";

export type CreateTerminalInput =
  | {
      readonly columns: number;
      readonly commandId?: string;
      readonly interactive: true;
      /** A listed program that runs in place of the login shell. */
      readonly program?: {
        readonly argv: readonly string[];
        readonly name: string;
      };
      readonly rows: number;
      readonly workspaceId: string;
    }
  | {
      readonly commandId?: string;
      readonly interactive?: false;
      readonly workspaceId: string;
    };

type OptionalCommandId<T extends { readonly commandId: string }> = Omit<
  T,
  "commandId"
> & { readonly commandId?: string };

const makeCreateTerminal =
  (node: CliNodeOperations) =>
  (input: CreateTerminalInput): CliNodeEffect<TerminalCreateResult> =>
    Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
      node.runValidatedNodeOperation(
        input.interactive === true
          ? {
              columns: input.columns,
              commandId,
              expectedRevision: "0",
              mode: "interactive",
              ...(input.program === undefined
                ? {}
                : { program: input.program }),
              rows: input.rows,
              workspaceId: input.workspaceId,
            }
          : {
              commandId,
              expectedRevision: "0",
              workspaceId: input.workspaceId,
            },
        Sdk.terminalCreateParametersSchema,
        (c, p, o) => c.createTerminal(p, o),
        { commandId },
      ),
    );

const makeMutate =
  (node: CliNodeOperations) =>
  <TParameters extends { readonly commandId: string }, TResult>(
    schema: Parameters<
      typeof node.runValidatedNodeOperation<TParameters, TResult>
    >[1],
    operation: Parameters<
      typeof node.runValidatedNodeOperation<TParameters, TResult>
    >[2],
  ) =>
  (input: OptionalCommandId<TParameters>): CliNodeEffect<TResult> =>
    Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
      node.runValidatedNodeOperation(
        { ...input, commandId },
        schema,
        operation,
        { commandId },
      ),
    );

const makeRead =
  (node: CliNodeOperations) =>
  <TParameters, TResult>(
    schema: Parameters<
      typeof node.runValidatedNodeOperation<TParameters, TResult>
    >[1],
    operation: Parameters<
      typeof node.runValidatedNodeOperation<TParameters, TResult>
    >[2],
  ) =>
  (input: TParameters): CliNodeEffect<TResult> =>
    node.runValidatedNodeOperation(input, schema, operation);

type Binders = {
  readonly mutate: ReturnType<typeof makeMutate>;
  readonly read: ReturnType<typeof makeRead>;
};

const makeControllerClient = ({ mutate, read }: Binders) => ({
  acquireTerminalController: mutate(
    Sdk.liveTerminalControllerAcquireParametersSchema,
    (c, p, o) => c.acquireTerminalController(p, o),
  ),
  releaseTerminalController: mutate(
    Sdk.liveTerminalControllerReleaseParametersSchema,
    (c, p, o) => c.releaseTerminalController(p, o),
  ),
  requestTerminalController: mutate(
    Sdk.liveTerminalControllerRequestParametersSchema,
    (c, p, o) => c.requestTerminalController(p, o),
  ),
  showTerminalControllerRequest: read(
    Sdk.liveTerminalControllerRequestShowParametersSchema,
    (c, p, o) => c.showTerminalControllerRequest(p, o),
  ),
});

const makeIoClient = ({ mutate, read }: Binders) => ({
  closeTerminal: mutate(Sdk.liveTerminalCloseParametersSchema, (c, p, o) =>
    c.closeTerminal(p, o),
  ),
  resizeTerminal: mutate(Sdk.liveTerminalResizeParametersSchema, (c, p, o) =>
    c.resizeTerminal(p, o),
  ),
  signalTerminal: mutate(Sdk.liveTerminalSignalParametersSchema, (c, p, o) =>
    c.signalTerminal(p, o),
  ),
  waitTerminal: read(Sdk.terminalWaitParametersSchema, (c, p, o) =>
    c.waitTerminal(p, o),
  ),
  writeTerminalInput: mutate(Sdk.liveTerminalWriteParametersSchema, (c, p, o) =>
    c.writeTerminalInput(p, o),
  ),
});

export const makeTerminalClient = (node: CliNodeOperations) => {
  const binders: Binders = { mutate: makeMutate(node), read: makeRead(node) };
  return {
    ...makeControllerClient(binders),
    ...makeIoClient(binders),
    createTerminal: makeCreateTerminal(node),
    listTerminalEvents: binders.read(
      Sdk.terminalEventsListParametersSchema,
      (c, p, o) => c.listTerminalEvents(p, o),
    ),
    listTerminals: binders.read(Sdk.terminalListParametersSchema, (c, p, o) =>
      c.listTerminals(p, o),
    ),
    readTerminal: binders.read(Sdk.terminalReadParametersSchema, (c, p, o) =>
      c.readTerminal(p, o),
    ),
    readTerminalScreen: binders.read(
      Sdk.terminalScreenParametersSchema,
      (c, p, o) => c.readTerminalScreen(p, o),
    ),
    showTerminal: (terminalId: string) =>
      binders.read(Sdk.terminalShowParametersSchema, (c, p, o) =>
        c.showTerminal(p, o),
      )({ terminalId }),
  };
};
