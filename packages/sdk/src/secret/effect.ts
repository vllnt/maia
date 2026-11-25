import {
  type SecretRequestParameters,
  secretRequestResultSchema,
  type SecretSetConfirmParameters,
  secretSetConfirmResultSchema,
  type SecretSetPreviewParameters,
  secretSetPreviewResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { SecretClient } from "./secret.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The secret response did not match the request.",
    );
};

const parseRequest = (value: unknown, input: SecretRequestParameters) => {
  const result = secretRequestResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId && result.name === input.name,
  );
  return result;
};
const parsePreview = (value: unknown, input: SecretSetPreviewParameters) => {
  const result = secretSetPreviewResultSchema.parse(value);
  requireMatch(result.name === input.name);
  return result;
};
const parseConfirm = (value: unknown, input: SecretSetConfirmParameters) => {
  const result = secretSetConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.name === input.name &&
      result.inputDigest === input.inputDigest,
  );
  return result;
};

/**
 * Asks for a secret by name and sets its value on one Node. A confirmation
 * with an unknown outcome reports `outcome_unknown`; no error or result here
 * repeats the value.
 */
export const makeSecretOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<SecretClient, MaiaClientError | TError> => ({
  confirmSecretSet: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "secret.set.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewSecretSet: (parameters, options) =>
    request(
      { method: "secret.set.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
  requestSecret: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "secret.request", parameters },
        { parse: (value) => parseRequest(value, parameters) },
        options,
      ),
      options,
    ),
});
