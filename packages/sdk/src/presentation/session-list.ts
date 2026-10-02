import {
  type PresentationSessionListParameters,
  presentationSessionListParametersSchema,
  type PresentationSessionListResult,
  presentationSessionListResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { LocalNodeEffectRequester } from "../request/effect.js";
import type { LocalNodeRequestOptions } from "../request/index.js";
import { MaiaClientError } from "../request/index.js";

const parse = (value: unknown, expected: PresentationSessionListParameters) => {
  const result = presentationSessionListResultSchema.parse(value);
  const target = result.target;
  if (
    result.catalogDigest !== expected.catalogDigest ||
    result.catalogVersion !== expected.catalogVersion ||
    result.viewId !== expected.viewId ||
    result.generation !== expected.generation ||
    target.containerId !== expected.target.containerId ||
    target.containerRevision !== expected.target.containerRevision ||
    target.projectId !== expected.target.projectId ||
    target.projectRevision !== expected.target.projectRevision ||
    target.membershipCursor !== expected.target.membershipCursor ||
    result.resources.items.length > expected.page.limit
  )
    throw new MaiaClientError(
      "invalid_response",
      "The Session presentation did not match the requested view.",
    );
  return result;
};
export const requestSessionList = <TError>(
  request: LocalNodeEffectRequester<TError>,
  input: PresentationSessionListParameters,
  options: LocalNodeRequestOptions,
): Effect.Effect<PresentationSessionListResult, MaiaClientError | TError> =>
  Effect.gen(function* () {
    const parameters = yield* Effect.try({
      catch: () =>
        new MaiaClientError(
          "invalid_request",
          "The Session presentation request failed runtime validation.",
        ),
      try: () => presentationSessionListParametersSchema.parse(input),
    });
    const expected = {
      ...parameters,
      page: { ...parameters.page },
      target: { ...parameters.target },
    };
    return yield* request(
      { method: "presentation.session-list.show", parameters },
      { parse: (value) => parse(value, expected) },
      options,
    );
  }).pipe(Effect.withSpan("PresentationClient.requestSessionList"));
