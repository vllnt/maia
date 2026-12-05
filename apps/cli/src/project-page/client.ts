import {
  type ProjectPageHistoryParameters,
  projectPageHistoryParametersSchema,
  type ProjectPageListParameters,
  projectPageListParametersSchema,
  type ProjectPageShowParameters,
  projectPageShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

/** A Project's pages: the list, one page at its current revision, and its history. */
export const makeProjectPageClient = (node: CliNodeOperations) => ({
  listProjectPageHistory: (input: ProjectPageHistoryParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectPageHistoryParametersSchema,
      (client, parameters, options) =>
        client.listProjectPageHistory(parameters, options),
    ),
  listProjectPages: (input: ProjectPageListParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectPageListParametersSchema,
      (client, parameters, options) =>
        client.listProjectPages(parameters, options),
    ),
  showProjectPage: (input: ProjectPageShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectPageShowParametersSchema,
      (client, parameters, options) =>
        client.showProjectPage(parameters, options),
    ),
});

export type ProjectPageCliDependencies = ReturnType<
  typeof makeProjectPageClient
>;
