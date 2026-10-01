import {
  type HoldListParameters,
  holdListParametersSchema,
  type HoldPlaceConfirmParameters,
  holdPlaceConfirmParametersSchema,
  type HoldPlacePreviewParameters,
  holdPlacePreviewParametersSchema,
  type HoldReleaseConfirmParameters,
  holdReleaseConfirmParametersSchema,
  type HoldReleasePreviewParameters,
  holdReleasePreviewParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/client.js";

const makeHoldConfirmationClient = (node: CliNodeOperations) => ({
  confirmHoldPlace: (input: HoldPlaceConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      holdPlaceConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmHoldPlace(parameters, options),
      { commandId: input.commandId },
    ),
  confirmHoldRelease: (input: HoldReleaseConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      holdReleaseConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmHoldRelease(parameters, options),
      { commandId: input.commandId },
    ),
});

/** Every hold operation goes through the public SDK; none has a coordinator tool. */
export const makeHoldClient = (node: CliNodeOperations) => ({
  ...makeHoldConfirmationClient(node),
  listHolds: (input: HoldListParameters) =>
    node.runValidatedNodeOperation(
      input,
      holdListParametersSchema,
      (client, parameters, options) => client.listHolds(parameters, options),
    ),
  previewHoldPlace: (input: HoldPlacePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      holdPlacePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewHoldPlace(parameters, options),
    ),
  previewHoldRelease: (input: HoldReleasePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      holdReleasePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewHoldRelease(parameters, options),
    ),
});

export type HoldCliDependencies = ReturnType<typeof makeHoldClient>;
