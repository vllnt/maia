import {
  type ProjectLinksChangeConfirmParameters,
  projectLinksChangeConfirmParametersSchema,
  type ProjectLinksChangePreviewParameters,
  projectLinksChangePreviewParametersSchema,
  type ProjectLinksListParameters,
  projectLinksListParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/**
 * A Project's links on the Node `--node` names: a read, and a change a
 * person previews, then confirms; the confirmation carries its command ID,
 * so an unknown outcome names what to reconcile.
 */
export const makeProjectLinksClient = (node: CliNodeOperations) => ({
  confirmProjectLinkChange: (input: ProjectLinksChangeConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectLinksChangeConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectLinkChange(parameters, options),
      { commandId: input.commandId },
    ),
  listProjectLinks: (input: ProjectLinksListParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectLinksListParametersSchema,
      (client, parameters, options) =>
        client.listProjectLinks(parameters, options),
    ),
  previewProjectLinkChange: (input: ProjectLinksChangePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectLinksChangePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectLinkChange(parameters, options),
    ),
});

export type ProjectLinksCliDependencies = ReturnType<
  typeof makeProjectLinksClient
>;
