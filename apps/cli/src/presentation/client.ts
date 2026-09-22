import {
  type PresentationCatalogParameters,
  presentationCatalogParametersSchema,
  type PresentationCatalogResult,
  type PresentationDirectoryParameters,
  presentationDirectoryParametersSchema,
  type PresentationDirectoryResult,
  type PresentationProjectListParameters,
  presentationProjectListParametersSchema,
  type PresentationProjectListResult,
} from "@maiaos/sdk";

import type { CliNodeOperations, CliNodeResult } from "../local-node/client.js";

export type PresentationCliDependencies = {
  readonly showPresentationCatalog: (
    input: PresentationCatalogParameters,
  ) => Promise<CliNodeResult<PresentationCatalogResult>>;
  readonly showProjectList: (
    input: PresentationProjectListParameters,
  ) => Promise<CliNodeResult<PresentationProjectListResult>>;
  readonly showWorkspaceDirectory: (
    input: PresentationDirectoryParameters,
  ) => Promise<CliNodeResult<PresentationDirectoryResult>>;
};

export const makePresentationClient = (
  node: CliNodeOperations,
): PresentationCliDependencies => ({
  showPresentationCatalog: (input: PresentationCatalogParameters) =>
    node.runValidatedNodeOperation(
      input,
      presentationCatalogParametersSchema,
      (client, parameters, options) =>
        client.showPresentationCatalog(parameters, options),
    ),
  showProjectList: (input) =>
    node.runValidatedNodeOperation(
      input,
      presentationProjectListParametersSchema,
      (client, parameters, options) =>
        client.showProjectList(parameters, options),
    ),
  showWorkspaceDirectory: (input: PresentationDirectoryParameters) =>
    node.runValidatedNodeOperation(
      input,
      presentationDirectoryParametersSchema,
      (client, parameters, options) =>
        client.showWorkspaceDirectory(parameters, options),
    ),
});
