import {
  presentationCatalogResultSchema,
  type PresentationDirectoryParameters,
  presentationDirectoryParametersSchema,
  type PresentationDirectoryResult,
  presentationDirectoryResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type {
  EffectClient,
  LocalNodeEffectRequester,
} from "../request/effect.js";
import type { LocalNodeRequestOptions } from "../request/index.js";
import { MaiaClientError } from "../request/index.js";

import type { PresentationClient } from "./client.js";
import { requestProjectList } from "./project-list.js";
import { requestSessionList } from "./session-list.js";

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
const requestDirectory = <TError>(
  request: LocalNodeEffectRequester<TError>,
  input: PresentationDirectoryParameters,
  options: LocalNodeRequestOptions,
): Effect.Effect<PresentationDirectoryResult, MaiaClientError | TError> =>
  Effect.gen(function* () {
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
    return yield* request(
      { method: "presentation.workspace-directory.show", parameters },
      { parse: (value) => parseDirectory(value, expected) },
      options,
    );
  }).pipe(Effect.withSpan("PresentationClient.requestDirectory"));

export const makePresentationOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<PresentationClient, MaiaClientError | TError> => ({
  showPresentationCatalog: (parameters, options) =>
    request(
      { method: "presentation.catalog.show", parameters },
      presentationCatalogResultSchema,
      options,
    ),
  showProjectList: (parameters, options) =>
    requestProjectList(request, parameters, options),
  showSessionList: (parameters, options) =>
    requestSessionList(request, parameters, options),
  showWorkspaceDirectory: (parameters, options) =>
    requestDirectory(request, parameters, options),
});
