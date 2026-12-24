import type {
  TurnAttachmentPolicyResult,
  TurnAttachmentReadResult,
  TurnAttachmentUpload,
  TurnCancelResult,
  TurnInterruptResult,
  TurnQueueEditResult,
  TurnQueueListResult,
  TurnQueuePromoteResult,
  TurnSendResult,
  TurnShowResult,
  TurnSteerConfirmParameters,
  TurnSteerConfirmResult,
  TurnSteerPreviewParameters,
  TurnSteerPreviewResult,
  TurnWaitParameters,
  TurnWaitResult,
} from "@maiaos/sdk";
import {
  MAX_TURN_WAIT_MILLISECONDS,
  turnAttachmentPolicyParametersSchema,
  turnAttachmentReadParametersSchema,
  turnCancelParametersSchema,
  turnInterruptParametersSchema,
  turnQueueEditParametersSchema,
  turnQueueListParametersSchema,
  turnQueuePromoteParametersSchema,
  turnSendParametersSchema,
  turnShowParametersSchema,
  turnWaitParametersSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type CliNodeEffect,
  type CliNodeOperations,
  commandIdentifier,
  repeatBoundedWait,
} from "../../../local-node/index.js";

export type InterruptTurnInput = {
  readonly commandId?: string;
  readonly expectedRevision: string;
  readonly turnId: string;
};

/** A cancel or a promote compares the queued turn's own revision, not its Session's. */
export type CancelTurnInput = InterruptTurnInput;

/** An edit names the queued turn at its own revision and the text that replaces its input. */
export type EditTurnInput = CancelTurnInput & { readonly prompt: string };

export type SendTurnInput = {
  /** Files already checked against the Node's limits; see `readTurnAttachments`. */
  readonly attachments?: readonly TurnAttachmentUpload[];
  readonly commandId?: string;
  /** `now` reaches the running turn; without it the message queues. */
  readonly delivery?: "now";
  readonly expectedRevision: string;
  readonly prompt: string;
  readonly sessionId: string;
};

export type WaitTurnsInput = {
  readonly mode: TurnWaitParameters["mode"];
  readonly timeoutMilliseconds: number;
  readonly turnIds: readonly string[];
};

/** The steer operations `turn steer` takes from the CLI's context. */
export type TurnSteer = {
  readonly confirmTurnSteer: (
    parameters: TurnSteerConfirmParameters,
  ) => CliNodeEffect<TurnSteerConfirmResult>;
  readonly previewTurnSteer: (
    parameters: TurnSteerPreviewParameters,
  ) => CliNodeEffect<TurnSteerPreviewResult>;
};

/**
 * A steer through this command's Node: the SDK binds the preview to its
 * request and verifies the steer's receipt, and an unknown outcome of
 * either names the command ID to reconcile.
 */
const makeTurnSteerClient = (node: CliNodeOperations): TurnSteer => ({
  confirmTurnSteer: (parameters) =>
    node.runNodeClientOperation(
      (client, options) => client.confirmTurnSteer(parameters, options),
      { commandId: parameters.commandId },
    ),
  previewTurnSteer: (parameters) =>
    node.runNodeClientOperation(
      (client, options) => client.previewTurnSteer(parameters, options),
      { commandId: parameters.commandId },
    ),
});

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

  const promoteQueuedTurn = (
    input: CancelTurnInput,
  ): CliNodeEffect<TurnQueuePromoteResult> =>
    Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
      node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: input.expectedRevision,
          turnId: input.turnId,
        },
        turnQueuePromoteParametersSchema,
        (client, parameters, options) =>
          client.promoteQueuedTurn(parameters, options),
        { commandId },
      ),
    );

  const editQueuedTurn = (
    input: EditTurnInput,
  ): CliNodeEffect<TurnQueueEditResult> =>
    Effect.flatMap(commandIdentifier(input.commandId), (commandId) =>
      node.runValidatedNodeOperation(
        {
          commandId,
          expectedRevision: input.expectedRevision,
          input: { text: input.prompt, type: "text" },
          turnId: input.turnId,
        },
        turnQueueEditParametersSchema,
        (client, parameters, options) =>
          client.editQueuedTurn(parameters, options),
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
          ...(input.attachments === undefined
            ? {}
            : { attachments: input.attachments }),
          ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
        },
        turnSendParametersSchema,
        (client, parameters, options) => client.sendTurn(parameters, options),
        { commandId },
      );
    });
  };

  const showTurnAttachmentPolicy = (
    sessionId: string,
  ): CliNodeEffect<TurnAttachmentPolicyResult> =>
    node.runValidatedNodeOperation(
      { sessionId },
      turnAttachmentPolicyParametersSchema,
      (client, parameters, options) =>
        client.showTurnAttachmentPolicy(parameters, options),
    );

  const readTurnAttachment = (
    sessionId: string,
    sha256: string,
  ): CliNodeEffect<TurnAttachmentReadResult> =>
    node.runValidatedNodeOperation(
      { sessionId, sha256 },
      turnAttachmentReadParametersSchema,
      (client, parameters, options) =>
        client.readTurnAttachment(parameters, options),
    );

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
    repeatBoundedWait({
      maxRequestMilliseconds: MAX_TURN_WAIT_MILLISECONDS,
      once: (waitMilliseconds) =>
        waitTurnsOnce({
          mode: input.mode,
          turnIds: input.turnIds,
          waitMilliseconds,
        }),
      satisfied: (value) => value.satisfied,
      timeoutMilliseconds: input.timeoutMilliseconds,
    });

  return {
    cancelTurn,
    editQueuedTurn,
    interruptTurn,
    listTurnQueue,
    promoteQueuedTurn,
    readTurnAttachment,
    sendTurn,
    showTurn,
    showTurnAttachmentPolicy,
    waitTurns: waitWithin,
    ...makeTurnSteerClient(node),
  };
};
