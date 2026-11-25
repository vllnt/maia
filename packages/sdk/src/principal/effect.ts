import {
  type PrincipalConfirmParameters,
  principalConfirmResultSchema,
  type PrincipalPreviewParameters,
  principalPreviewResultSchema,
  principalShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { PrincipalClient } from "./principal.js";

type Change = PrincipalPreviewParameters["change"];

const sameChange = (left: Change, right: Change): boolean =>
  left.kind === "create"
    ? right.kind === "create" &&
      left.name === right.name &&
      left.role === right.role
    : right.kind === "revoke" && left.principalId === right.principalId;

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The principal response did not match the request.",
    );
};

const parsePreview = (value: unknown, input: PrincipalPreviewParameters) => {
  const result = principalPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      sameChange(result.change, input.change),
  );
  return result;
};

const parseConfirm = (value: unknown, input: PrincipalConfirmParameters) => {
  const result = principalConfirmResultSchema.parse(value);
  const { change, revision } = input;
  requireMatch(
    BigInt(result.revision) === BigInt(revision) + 1n &&
      (change.kind === "create"
        ? result.name === change.name &&
          result.role === change.role &&
          result.state === "active"
        : result.principalId === change.principalId &&
          result.state === "revoked"),
  );
  return result;
};

/**
 * Bot principals: a person shows them, previews a change and confirms it. A
 * confirm with an unknown outcome reports `outcome_unknown`, and a replay never
 * carries the token again.
 */
export const makePrincipalOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<PrincipalClient, MaiaClientError | TError> => ({
  confirmPrincipal: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "node.principal.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewPrincipal: (parameters, options) =>
    request(
      { method: "node.principal.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
  showPrincipals: (options) =>
    request(
      { method: "node.principal.show", parameters: {} },
      principalShowResultSchema,
      options,
    ),
});
