import {
  type PairingConfirmParameters,
  pairingConfirmResultSchema,
  type PairingPreviewParameters,
  pairingPreviewResultSchema,
  type PairingRedeemParameters,
  pairingRedeemResultSchema,
  pairingShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { PairingClient } from "./pairing.js";

type Change = PairingPreviewParameters["change"];

const sameChange = (left: Change, right: Change): boolean =>
  left.kind === "create"
    ? right.kind === "create" && left.role === right.role
    : right.kind === "revoke" && left.pairingId === right.pairingId;

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The pairing response did not match the request.",
    );
};

const parsePreview = (value: unknown, input: PairingPreviewParameters) => {
  const result = pairingPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      sameChange(result.change, input.change),
  );
  return result;
};

const parseConfirm = (value: unknown, input: PairingConfirmParameters) => {
  const result = pairingConfirmResultSchema.parse(value);
  const { change, revision } = input;
  requireMatch(
    BigInt(result.revision) === BigInt(revision) + 1n &&
      (change.kind === "create"
        ? result.role === change.role && result.state === "pending"
        : result.pairingId === change.pairingId && result.state === "revoked"),
  );
  return result;
};

const parseRedeem = (value: unknown, input: PairingRedeemParameters) => {
  const result = pairingRedeemResultSchema.parse(value);
  requireMatch(result.clientId === input.clientId);
  return result;
};

type Operations<TError, TKey extends keyof PairingClient> = Pick<
  EffectClient<PairingClient, MaiaClientError | TError>,
  TKey
>;

/** What a person does: show the pairings, preview a change and confirm it. */
const makeControlOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Operations<
  TError,
  "confirmPairing" | "previewPairing" | "showPairings"
> => ({
  confirmPairing: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "node.pairing.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewPairing: (parameters, options) =>
    request(
      { method: "node.pairing.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
  showPairings: (options) =>
    request(
      { method: "node.pairing.show", parameters: {} },
      pairingShowResultSchema,
      options,
    ),
});

/**
 * One-time pairing of a client: a person previews and confirms a code or a
 * revocation; a client redeems its code. A confirm or a redeem with an unknown
 * outcome reports `outcome_unknown`, and a replay never carries a code or a
 * credential again.
 */
export const makePairingOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<PairingClient, MaiaClientError | TError> => ({
  ...makeControlOperations(request),
  redeemPairing: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "node.pairing.redeem", parameters },
        { parse: (value) => parseRedeem(value, parameters) },
        options,
      ),
      options,
    ),
});
