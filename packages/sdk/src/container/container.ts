import type {
  ContainerCreateConfirmParameters,
  ContainerCreateConfirmResult,
  ContainerCreatePreviewParameters,
  ContainerCreatePreviewResult,
  ContainerListParameters,
  ContainerListResult,
  ContainerRenameConfirmParameters,
  ContainerRenameConfirmResult,
  ContainerRenamePreviewParameters,
  ContainerRenamePreviewResult,
  ContainerShowParameters,
  ContainerShowResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeContainerOperations } from "./effect.js";

export type ContainerClient = {
  readonly confirmContainerCreate: (
    parameters: ContainerCreateConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ContainerCreateConfirmResult>;
  readonly confirmContainerRename: (
    parameters: ContainerRenameConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ContainerRenameConfirmResult>;
  readonly listContainers: (
    parameters: ContainerListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ContainerListResult>;
  readonly previewContainerCreate: (
    parameters: ContainerCreatePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ContainerCreatePreviewResult>;
  readonly previewContainerRename: (
    parameters: ContainerRenamePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ContainerRenamePreviewResult>;
  readonly showContainer: (
    parameters: ContainerShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ContainerShowResult>;
};

export const makeContainerClient = (
  request: LocalNodeRequester,
): ContainerClient =>
  toPromiseClient<ContainerClient>(
    makeContainerOperations(fromPromiseRequester(request)),
  );

export {
  type Container,
  type ContainerCreateConfirmParameters,
  containerCreateConfirmParametersSchema,
  type ContainerCreateConfirmResult,
  type ContainerCreatePreviewParameters,
  containerCreatePreviewParametersSchema,
  type ContainerCreatePreviewResult,
  type ContainerListParameters,
  containerListParametersSchema,
  type ContainerListResult,
  type ContainerProjectSummary,
  containerProjectSummarySchema,
  type ContainerRenameConfirmParameters,
  containerRenameConfirmParametersSchema,
  type ContainerRenameConfirmResult,
  type ContainerRenamePreviewParameters,
  containerRenamePreviewParametersSchema,
  type ContainerRenamePreviewResult,
  containerSchema,
  type ContainerShowParameters,
  containerShowParametersSchema,
  type ContainerShowResult,
} from "@maiaos/protocol";
