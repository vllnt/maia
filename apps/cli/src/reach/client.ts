import {
  type ReachConfirmParameters,
  reachConfirmParametersSchema,
  type ReachConfirmResult,
  type ReachPreviewParameters,
  reachPreviewParametersSchema,
  type ReachPreviewResult,
  type ReachShowResult,
} from "@maiaos/sdk";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

/**
 * The Node's private-network reach: a read, and a change a person previews,
 * then confirms; the confirmation carries its command ID, so an unknown
 * outcome names what to reconcile.
 */
export const makeReachClient = (node: CliNodeOperations) => ({
  confirmReach: (
    input: ReachConfirmParameters,
  ): CliNodeEffect<ReachConfirmResult> =>
    node.runValidatedNodeOperation(
      input,
      reachConfirmParametersSchema,
      (client, parameters, options) => client.confirmReach(parameters, options),
      { commandId: input.commandId },
    ),
  previewReach: (
    input: ReachPreviewParameters,
  ): CliNodeEffect<ReachPreviewResult> =>
    node.runValidatedNodeOperation(
      input,
      reachPreviewParametersSchema,
      (client, parameters, options) => client.previewReach(parameters, options),
    ),
  showReach: (): CliNodeEffect<ReachShowResult> =>
    node.runNodeClientOperation((client, options) => client.showReach(options)),
});

export type ReachCliDependencies = ReturnType<typeof makeReachClient>;
