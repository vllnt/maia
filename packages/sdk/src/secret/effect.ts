import {
  DEFAULT_SECRET_HEADER,
  type SecretHttpParameters,
  secretHttpResultSchema,
  type SecretReferenceParameters,
  secretReferenceResultSchema,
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
type Binding = { readonly header?: string; readonly origin?: string };

/** A preview or a confirmation names the origin the request named, and its header or the default one. */
const sameBinding = (result: Binding, input: Binding): boolean =>
  result.origin === input.origin &&
  result.header ===
    (input.origin === undefined
      ? undefined
      : (input.header ?? DEFAULT_SECRET_HEADER));

const parsePreview = (value: unknown, input: SecretSetPreviewParameters) => {
  const result = secretSetPreviewResultSchema.parse(value);
  requireMatch(result.name === input.name && sameBinding(result, input));
  return result;
};
const parseReference = (value: unknown, input: SecretReferenceParameters) => {
  const result = secretReferenceResultSchema.parse(value);
  requireMatch(result.name === input.name);
  return result;
};
const parseHttp = (value: unknown, input: SecretHttpParameters) => {
  const result = secretHttpResultSchema.parse(value);
  requireMatch(result.commandId === input.commandId);
  return result;
};
const parseConfirm = (value: unknown, input: SecretSetConfirmParameters) => {
  const result = secretSetConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.name === input.name &&
      result.inputDigest === input.inputDigest &&
      sameBinding(result, input),
  );
  return result;
};

/** A Session's reference to a secret and the one request that spends it. */
const makeSecretUseOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<SecretClient, MaiaClientError | TError>,
  "referenceSecret" | "sendSecretHttp"
> => ({
  referenceSecret: (parameters, options) =>
    request(
      { method: "secret.reference", parameters },
      { parse: (value) => parseReference(value, parameters) },
      options,
    ),
  sendSecretHttp: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "secret.http", parameters },
        { parse: (value) => parseHttp(value, parameters) },
        options,
      ),
      options,
    ),
});

/**
 * Asks for a secret by name and sets its value on one Node. A confirmation
 * with an unknown outcome reports `outcome_unknown`; no error or result here
 * repeats the value.
 */
export const makeSecretOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<SecretClient, MaiaClientError | TError> => ({
  ...makeSecretUseOperations(request),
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
