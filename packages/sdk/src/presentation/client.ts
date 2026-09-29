import {
  type PresentationCatalogParameters,
  type PresentationCatalogResult,
  presentationCatalogResultSchema,
  type PresentationDirectoryParameters,
  presentationDirectoryParametersSchema,
  type PresentationDirectoryResult,
  presentationDirectoryResultSchema,
  type PresentationProjectListParameters,
  type PresentationProjectListResult,
  type PresentationSessionListParameters,
  type PresentationSessionListResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";
import { MaiaClientError } from "../request/index.js";

import { requestProjectList } from "./project-list.js";
import { requestSessionList } from "./session-list.js";

export type PresentationClient = {
  readonly showPresentationCatalog: (
    parameters: PresentationCatalogParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PresentationCatalogResult>;
  readonly showProjectList: (
    parameters: PresentationProjectListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PresentationProjectListResult>;
  readonly showSessionList: (
    parameters: PresentationSessionListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PresentationSessionListResult>;
  readonly showWorkspaceDirectory: (
    parameters: PresentationDirectoryParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<PresentationDirectoryResult>;
};
const parseDirectory = (
  value: unknown,
  parameters: PresentationDirectoryParameters,
) => {
  const result = presentationDirectoryResultSchema.parse(value);
  if (
    result.catalogDigest !== parameters.catalogDigest ||
    result.catalogVersion !== parameters.catalogVersion ||
    result.viewId !== parameters.viewId ||
    result.generation !== parameters.generation ||
    result.resources.items.length > parameters.page.limit
  )
    throw new MaiaClientError(
      "invalid_response",
      "The presentation response did not match the requested view.",
    );
  return result;
};
const requestDirectory = Effect.fn("PresentationClient.requestDirectory")(
  function* (
    request: LocalNodeRequester,
    input: PresentationDirectoryParameters,
    options: LocalNodeRequestOptions,
  ) {
    const parameters = yield* Effect.try({
      catch: () =>
        new MaiaClientError(
          "invalid_request",
          "The presentation request failed runtime validation.",
        ),
      try: () => presentationDirectoryParametersSchema.parse(input),
    });
    // Correlation belongs to this request, never the caller's mutable object.
    const expected = { ...parameters, page: { ...parameters.page } };
    return yield* Effect.tryPromise({
      catch: (error) => error,
      try: () =>
        request(
          { method: "presentation.workspace-directory.show", parameters },
          { parse: (value) => parseDirectory(value, expected) },
          options,
        ),
    });
  },
);

export const makePresentationClient = (
  request: LocalNodeRequester,
): PresentationClient => ({
  showPresentationCatalog: (parameters, options) =>
    request(
      { method: "presentation.catalog.show", parameters },
      presentationCatalogResultSchema,
      options,
    ),
  showProjectList: (parameters, options) =>
    Effect.runPromise(requestProjectList(request, parameters, options)),
  showSessionList: (parameters, options) =>
    Effect.runPromise(requestSessionList(request, parameters, options)),
  showWorkspaceDirectory: (parameters, options) =>
    Effect.runPromise(requestDirectory(request, parameters, options)),
});
