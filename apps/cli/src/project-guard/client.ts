import {
  type ProjectGuardConfirmParameters,
  projectGuardConfirmParametersSchema,
  type ProjectGuardPreviewParameters,
  projectGuardPreviewParametersSchema,
  type ProjectGuardShowParameters,
  projectGuardShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/**
 * A Project's Session guards: a read, and a change a person previews, then
 * confirms; the confirmation carries its command id, so an unknown outcome
 * names what to reconcile.
 */
export const makeProjectGuardClient = (node: CliNodeOperations) => ({
  confirmProjectGuard: (input: ProjectGuardConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectGuardConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectGuard(parameters, options),
      { commandId: input.commandId },
    ),
  previewProjectGuard: (input: ProjectGuardPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectGuardPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectGuard(parameters, options),
    ),
  showProjectGuard: (input: ProjectGuardShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectGuardShowParametersSchema,
      (client, parameters, options) =>
        client.showProjectGuard(parameters, options),
    ),
});

export type ProjectGuardCliDependencies = ReturnType<
  typeof makeProjectGuardClient
>;
