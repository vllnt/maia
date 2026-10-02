import {
  type PresentationProjectListParameters,
  presentationProjectListParametersSchema,
  type PresentationProjectListResult,
  presentationProjectListResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { LocalNodeEffectRequester } from "../request/effect.js";
import type { LocalNodeRequestOptions } from "../request/index.js";
import { MaiaClientError } from "../request/index.js";

const parse = (value: unknown, expected: PresentationProjectListParameters) => {
  const result = presentationProjectListResultSchema.parse(value);
  if (
    result.catalogDigest !== expected.catalogDigest ||
    result.catalogVersion !== expected.catalogVersion ||
    result.viewId !== expected.viewId ||
    result.generation !== expected.generation ||
    result.resources.container.id !== expected.page.containerId ||
    result.membershipCursor !== expected.page.afterCursor ||
    result.resources.projects.length > expected.page.limit
  )
    throw new MaiaClientError(
      "invalid_response",
      "The Project presentation did not match the requested view.",
    );
  return result;
};
export const requestProjectList = <TError>(
  request: LocalNodeEffectRequester<TError>,
  input: PresentationProjectListParameters,
  options: LocalNodeRequestOptions,
): Effect.Effect<PresentationProjectListResult, MaiaClientError | TError> =>
  Effect.gen(function* () {
    const parameters = yield* Effect.try({
      catch: () =>
        new MaiaClientError(
          "invalid_request",
          "The Project presentation request failed runtime validation.",
        ),
      try: () => presentationProjectListParametersSchema.parse(input),
    });
    const expected = { ...parameters, page: { ...parameters.page } };
    return yield* request(
      { method: "presentation.project-list.show", parameters },
      { parse: (value) => parse(value, expected) },
      options,
    );
  }).pipe(Effect.withSpan("PresentationClient.requestProjectList"));
