import {
  type ContainerCreateConfirmParameters,
  type ContainerCreateConfirmResult,
  containerCreateConfirmResultSchema,
  type ContainerCreatePreviewParameters,
  type ContainerCreatePreviewResult,
  containerCreatePreviewResultSchema,
  type ContainerListParameters,
  type ContainerListResult,
  containerListResultSchema,
  type ContainerRenameConfirmParameters,
  type ContainerRenameConfirmResult,
  containerRenameConfirmResultSchema,
  type ContainerRenamePreviewParameters,
  type ContainerRenamePreviewResult,
  containerRenamePreviewResultSchema,
  type ContainerShowParameters,
  type ContainerShowResult,
  containerShowResultSchema,
} from "@maiaos/protocol";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";
import { MaiaClientError } from "../request/index.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The container response did not match the request.",
    );
};
const previewMatches = (
  result: ContainerCreatePreviewResult | ContainerRenamePreviewResult,
  input: ContainerCreatePreviewParameters,
) => {
  requireMatch(
    result.commandId === input.commandId && result.name === input.name.trim(),
  );
};
const confirmationMatches = (
  result: ContainerCreateConfirmResult | ContainerRenameConfirmResult,
  input: ContainerCreateConfirmParameters,
) => {
  requireMatch(
    result.commandId === input.commandId &&
      result.inputDigest === input.inputDigest &&
      result.container.name === input.name.trim(),
  );
};
const parseCreateConfirmation = (
  value: unknown,
  parameters: ContainerCreateConfirmParameters,
) => {
  const result = containerCreateConfirmResultSchema.parse(value);
  confirmationMatches(result, parameters);
  return result;
};
const parseRenameConfirmation = (
  value: unknown,
  parameters: ContainerRenameConfirmParameters,
) => {
  const result = containerRenameConfirmResultSchema.parse(value);
  confirmationMatches(result, parameters);
  requireMatch(
    result.container.id === parameters.containerId &&
      result.expectedRevision === parameters.expectedRevision,
  );
  return result;
};
const parseCreatePreview = (
  value: unknown,
  parameters: ContainerCreatePreviewParameters,
) => {
  const result = containerCreatePreviewResultSchema.parse(value);
  previewMatches(result, parameters);
  return result;
};
const parseRenamePreview = (
  value: unknown,
  parameters: ContainerRenamePreviewParameters,
) => {
  const result = containerRenamePreviewResultSchema.parse(value);
  previewMatches(result, parameters);
  requireMatch(
    result.containerId === parameters.containerId &&
      result.expectedRevision === parameters.expectedRevision,
  );
  return result;
};
const parseList = (value: unknown, parameters: ContainerListParameters) => {
  const result = containerListResultSchema.parse(value);
  requireMatch(result.items.length <= parameters.limit);
  return result;
};
const parseShow = (value: unknown, parameters: ContainerShowParameters) => {
  const result = containerShowResultSchema.parse(value);
  requireMatch(
    result.container.id === parameters.containerId &&
      result.projects.length <= parameters.limit,
  );
  return result;
};
const makeContainerConfirmationClient = (
  request: LocalNodeRequester,
): Pick<
  ContainerClient,
  "confirmContainerCreate" | "confirmContainerRename"
> => ({
  confirmContainerCreate: (parameters, options) =>
    request(
      { method: "container.create.confirm", parameters },
      {
        parse: (value) => parseCreateConfirmation(value, parameters),
      },
      options,
    ),
  confirmContainerRename: (parameters, options) =>
    request(
      { method: "container.rename.confirm", parameters },
      {
        parse: (value) => parseRenameConfirmation(value, parameters),
      },
      options,
    ),
});
const makeContainerListClient = (
  request: LocalNodeRequester,
): Pick<ContainerClient, "listContainers"> => ({
  listContainers: (parameters, options) =>
    request(
      { method: "container.list", parameters },
      {
        parse: (value) => parseList(value, parameters),
      },
      options,
    ),
});
const makeContainerPreviewClient = (
  request: LocalNodeRequester,
): Pick<
  ContainerClient,
  "previewContainerCreate" | "previewContainerRename"
> => ({
  previewContainerCreate: (parameters, options) =>
    request(
      { method: "container.create.preview", parameters },
      {
        parse: (value) => parseCreatePreview(value, parameters),
      },
      options,
    ),
  previewContainerRename: (parameters, options) =>
    request(
      { method: "container.rename.preview", parameters },
      {
        parse: (value) => parseRenamePreview(value, parameters),
      },
      options,
    ),
});
const makeContainerShowClient = (
  request: LocalNodeRequester,
): Pick<ContainerClient, "showContainer"> => ({
  showContainer: (parameters, options) =>
    request(
      { method: "container.show", parameters },
      {
        parse: (value) => parseShow(value, parameters),
      },
      options,
    ),
});
export const makeContainerClient = (
  request: LocalNodeRequester,
): ContainerClient => ({
  ...makeContainerConfirmationClient(request),
  ...makeContainerPreviewClient(request),
  ...makeContainerListClient(request),
  ...makeContainerShowClient(request),
});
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
