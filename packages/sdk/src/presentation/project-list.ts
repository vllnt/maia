import {
  type PresentationProjectListParameters,
  presentationProjectListParametersSchema,
  presentationProjectListResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";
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
export const requestProjectList = Effect.fn(
  "PresentationClient.requestProjectList",
)(function* (
  request: LocalNodeRequester,
  input: PresentationProjectListParameters,
  options: LocalNodeRequestOptions,
) {
  const parameters = yield* Effect.try({
    catch: () =>
      new MaiaClientError(
        "invalid_request",
        "The Project presentation request failed runtime validation.",
      ),
    try: () => presentationProjectListParametersSchema.parse(input),
  });
  const expected = { ...parameters, page: { ...parameters.page } };
  return yield* Effect.tryPromise({
    catch: (error) => error,
    try: () =>
      request(
        { method: "presentation.project-list.show", parameters },
        { parse: (value) => parse(value, expected) },
        options,
      ),
  });
});
