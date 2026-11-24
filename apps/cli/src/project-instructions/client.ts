import {
  type ProjectInstructionsChangeConfirmParameters,
  projectInstructionsChangeConfirmParametersSchema,
  type ProjectInstructionsChangePreviewParameters,
  projectInstructionsChangePreviewParametersSchema,
  type ProjectInstructionsShowParameters,
  projectInstructionsShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/**
 * A Project's instructions: a read, and a change a person previews, then
 * confirms; the confirmation carries its command id, so an unknown outcome
 * names what to reconcile.
 */
export const makeProjectInstructionsClient = (node: CliNodeOperations) => ({
  confirmProjectInstructionsChange: (
    input: ProjectInstructionsChangeConfirmParameters,
  ) =>
    node.runValidatedNodeOperation(
      input,
      projectInstructionsChangeConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectInstructionsChange(parameters, options),
      { commandId: input.commandId },
    ),
  previewProjectInstructionsChange: (
    input: ProjectInstructionsChangePreviewParameters,
  ) =>
    node.runValidatedNodeOperation(
      input,
      projectInstructionsChangePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectInstructionsChange(parameters, options),
    ),
  showProjectInstructions: (input: ProjectInstructionsShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectInstructionsShowParametersSchema,
      (client, parameters, options) =>
        client.showProjectInstructions(parameters, options),
    ),
});

export type ProjectInstructionsCliDependencies = ReturnType<
  typeof makeProjectInstructionsClient
>;
