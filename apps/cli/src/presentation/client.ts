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
  type PresentationSessionListParameters,
  presentationSessionListParametersSchema,
  type PresentationSessionListResult,
} from "@maiaos/sdk";

import type { CliNodeOperations, CliNodeResult } from "../local-node/client.js";

export type PresentationCliDependencies = {
  readonly showPresentationCatalog: (
    input: PresentationCatalogParameters,
  ) => Promise<CliNodeResult<PresentationCatalogResult>>;
  readonly showProjectList: (
    input: PresentationProjectListParameters,
  ) => Promise<CliNodeResult<PresentationProjectListResult>>;
  readonly showSessionList: (
    input: PresentationSessionListParameters,
  ) => Promise<CliNodeResult<PresentationSessionListResult>>;
  readonly showWorkspaceDirectory: (
    input: PresentationDirectoryParameters,
  ) => Promise<CliNodeResult<PresentationDirectoryResult>>;
};

const catalog = (
  node: CliNodeOperations,
  input: PresentationCatalogParameters,
) =>
  node.runValidatedNodeOperation(
    input,
    presentationCatalogParametersSchema,
    (client, parameters, options) =>
      client.showPresentationCatalog(parameters, options),
  );

export const makePresentationClient = (
  node: CliNodeOperations,
): PresentationCliDependencies => ({
  showPresentationCatalog: (input) => catalog(node, input),
  showProjectList: (input) =>
    node.runValidatedNodeOperation(
      input,
      presentationProjectListParametersSchema,
      (client, parameters, options) =>
        client.showProjectList(parameters, options),
    ),
  showSessionList: (input) =>
    node.runValidatedNodeOperation(
      input,
      presentationSessionListParametersSchema,
      (client, parameters, options) =>
        client.showSessionList(parameters, options),
    ),
  showWorkspaceDirectory: (input: PresentationDirectoryParameters) =>
    node.runValidatedNodeOperation(
      input,
      presentationDirectoryParametersSchema,
      (client, parameters, options) =>
        client.showWorkspaceDirectory(parameters, options),
    ),
});
