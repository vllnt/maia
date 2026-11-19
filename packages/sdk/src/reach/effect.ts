import {
  type ReachConfirmParameters,
  reachConfirmResultSchema,
  type ReachPreviewParameters,
  reachPreviewResultSchema,
  reachShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { ReachClient } from "./reach.js";

type Bind = ReachPreviewParameters["change"]["bind"];

const sameBind = (left: Bind, right: Bind): boolean =>
  left?.address === right?.address && left?.port === right?.port;

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The reach response did not match the request.",
    );
};

const parseConfirm = (value: unknown, input: ReachConfirmParameters) => {
  const result = reachConfirmResultSchema.parse(value);
  requireMatch(
    sameBind(result.bind, input.change.bind) &&
      BigInt(result.revision) === BigInt(input.revision) + 1n,
  );
  return result;
};

const parsePreview = (value: unknown, input: ReachPreviewParameters) => {
  const result = reachPreviewResultSchema.parse(value);
  // D-238: a preview of a bind that does not name its transport would hide the warning.
  requireMatch(
    result.commandId === input.commandId &&
      sameBind(result.change.bind, input.change.bind) &&
      (result.change.bind === undefined ||
        result.transport === "cleartext-http"),
  );
  return result;
};

/** The private-network reach of the Node; a confirm with an unknown outcome reports `outcome_unknown`. */
export const makeReachOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ReachClient, MaiaClientError | TError> => ({
  confirmReach: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "node.reach.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewReach: (parameters, options) =>
    request(
      { method: "node.reach.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
  showReach: (options) =>
    request(
      { method: "node.reach.show", parameters: {} },
      reachShowResultSchema,
      options,
    ),
});
