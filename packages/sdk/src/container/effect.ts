import {
  type ContainerCreateConfirmParameters,
  type ContainerCreateConfirmResult,
  containerCreateConfirmResultSchema,
  type ContainerCreatePreviewParameters,
  type ContainerCreatePreviewResult,
  containerCreatePreviewResultSchema,
  type ContainerIndexListParameters,
  containerIndexListResultSchema,
  type ContainerListParameters,
  containerListResultSchema,
  type ContainerRenameConfirmParameters,
  type ContainerRenameConfirmResult,
  containerRenameConfirmResultSchema,
  type ContainerRenamePreviewParameters,
  type ContainerRenamePreviewResult,
  containerRenamePreviewResultSchema,
  type ContainerShowParameters,
  containerShowResultSchema,
} from "@maiaos/protocol";

import type {
  EffectClient,
  LocalNodeEffectRequester,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { ContainerClient } from "./container.js";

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
/** A page holds at most `limit` rows: a Project, or a Workspace with none. */
const parseIndex = (
  value: unknown,
  parameters: ContainerIndexListParameters,
) => {
  const result = containerIndexListResultSchema.parse(value);
  requireMatch(
    result.items.reduce(
      (rows, item) => rows + Math.max(item.projects.length, 1),
      0,
    ) <= parameters.limit,
  );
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
const makeContainerConfirmationClient = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<ContainerClient, TError>,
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
const makeContainerListClient = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<ContainerClient, TError>,
  "listContainerIndex" | "listContainers"
> => ({
  listContainerIndex: (parameters, options) =>
    request(
      { method: "container.index.list", parameters },
      {
        parse: (value) => parseIndex(value, parameters),
      },
      options,
    ),
  listContainers: (parameters, options) =>
    request(
      { method: "container.list", parameters },
      {
        parse: (value) => parseList(value, parameters),
      },
      options,
    ),
});
const makeContainerPreviewClient = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<ContainerClient, TError>,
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
const makeContainerShowClient = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<EffectClient<ContainerClient, TError>, "showContainer"> => ({
  showContainer: (parameters, options) =>
    request(
      { method: "container.show", parameters },
      {
        parse: (value) => parseShow(value, parameters),
      },
      options,
    ),
});
export const makeContainerOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ContainerClient, TError> => ({
  ...makeContainerConfirmationClient(request),
  ...makeContainerPreviewClient(request),
  ...makeContainerListClient(request),
  ...makeContainerShowClient(request),
});
