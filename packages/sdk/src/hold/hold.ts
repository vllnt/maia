import {
  type HoldListParameters,
  type HoldListResult,
  holdListResultSchema,
  type HoldPlaceConfirmParameters,
  type HoldPlaceConfirmResult,
  holdPlaceConfirmResultSchema,
  type HoldPlacePreviewParameters,
  type HoldPlacePreviewResult,
  holdPlacePreviewResultSchema,
  type HoldReleaseConfirmParameters,
  type HoldReleaseConfirmResult,
  holdReleaseConfirmResultSchema,
  type HoldReleasePreviewParameters,
  type HoldReleasePreviewResult,
  holdReleasePreviewResultSchema,
  type HoldTarget,
} from "@maiaos/protocol";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";
import { MaiaClientError, verifiedMutation } from "../request/index.js";

export type HoldClient = {
  readonly confirmHoldPlace: (
    parameters: HoldPlaceConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HoldPlaceConfirmResult>;
  readonly confirmHoldRelease: (
    parameters: HoldReleaseConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HoldReleaseConfirmResult>;
  readonly listHolds: (
    parameters: HoldListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HoldListResult>;
  readonly previewHoldPlace: (
    parameters: HoldPlacePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HoldPlacePreviewResult>;
  readonly previewHoldRelease: (
    parameters: HoldReleasePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<HoldReleasePreviewResult>;
};

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The hold response did not match the request.",
    );
};

const targetKeys = (targets: readonly HoldTarget[]): string =>
  targets
    .map((target) => `${target.kind}:${target.id}`)
    .toSorted()
    .join("\n");

/** The Node echoes the exact targets, mode and reason it bound. */
const placeMatches = (
  result: {
    readonly commandId: string;
    readonly reason: string;
    readonly running: string;
    readonly targets: readonly HoldTarget[];
  },
  input: HoldPlacePreviewParameters,
): boolean =>
  result.commandId === input.commandId &&
  result.reason === input.reason.trim() &&
  result.running === input.running &&
  targetKeys(result.targets) === targetKeys(input.targets);

const parsePlacePreview = (
  value: unknown,
  parameters: HoldPlacePreviewParameters,
): HoldPlacePreviewResult => {
  const result = holdPlacePreviewResultSchema.parse(value);
  requireMatch(placeMatches(result, parameters));
  return result;
};

const parsePlaceConfirmation = (
  value: unknown,
  parameters: HoldPlaceConfirmParameters,
): HoldPlaceConfirmResult => {
  const result = holdPlaceConfirmResultSchema.parse(value);
  requireMatch(
    result.inputDigest === parameters.inputDigest &&
      placeMatches({ ...result.hold, commandId: result.commandId }, parameters),
  );
  return result;
};

const parseReleasePreview = (
  value: unknown,
  parameters: HoldReleasePreviewParameters,
): HoldReleasePreviewResult => {
  const result = holdReleasePreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      result.holdId === parameters.holdId &&
      result.expectedRevision === parameters.expectedRevision,
  );
  return result;
};

const parseReleaseConfirmation = (
  value: unknown,
  parameters: HoldReleaseConfirmParameters,
): HoldReleaseConfirmResult => {
  const result = holdReleaseConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      result.inputDigest === parameters.inputDigest &&
      result.hold.id === parameters.holdId &&
      result.expectedRevision === parameters.expectedRevision,
  );
  return result;
};

const parseList = (
  value: unknown,
  parameters: HoldListParameters,
): HoldListResult => {
  const result = holdListResultSchema.parse(value);
  requireMatch(
    result.items.length <= parameters.limit &&
      result.items.every(
        (hold) =>
          parameters.state === undefined || hold.state === parameters.state,
      ),
  );
  return result;
};

const makeHoldPlaceClient = (
  request: LocalNodeRequester,
): Pick<HoldClient, "confirmHoldPlace" | "previewHoldPlace"> => ({
  confirmHoldPlace: (parameters, options) =>
    verifiedMutation(
      () =>
        request(
          { method: "hold.place.confirm", parameters },
          { parse: (value) => parsePlaceConfirmation(value, parameters) },
          options,
        ),
      options,
    ),
  previewHoldPlace: (parameters, options) =>
    request(
      { method: "hold.place.preview", parameters },
      { parse: (value) => parsePlacePreview(value, parameters) },
      options,
    ),
});

const makeHoldReleaseClient = (
  request: LocalNodeRequester,
): Pick<HoldClient, "confirmHoldRelease" | "previewHoldRelease"> => ({
  confirmHoldRelease: (parameters, options) =>
    verifiedMutation(
      () =>
        request(
          { method: "hold.release.confirm", parameters },
          { parse: (value) => parseReleaseConfirmation(value, parameters) },
          options,
        ),
      options,
    ),
  previewHoldRelease: (parameters, options) =>
    request(
      { method: "hold.release.preview", parameters },
      { parse: (value) => parseReleasePreview(value, parameters) },
      options,
    ),
});

/** Emergency hold operations a person confirms; coordinators have no tool for them. */
export const makeHoldClient = (request: LocalNodeRequester): HoldClient => ({
  ...makeHoldPlaceClient(request),
  ...makeHoldReleaseClient(request),
  listHolds: (parameters, options) =>
    request(
      { method: "hold.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
});
export {
  type Hold,
  HOLD_ADMISSION_ERROR_CODE,
  type HoldListParameters,
  holdListParametersSchema,
  type HoldListResult,
  type HoldPlaceConfirmParameters,
  holdPlaceConfirmParametersSchema,
  type HoldPlaceConfirmResult,
  type HoldPlacePreviewParameters,
  holdPlacePreviewParametersSchema,
  type HoldPlacePreviewResult,
  type HoldReleaseConfirmParameters,
  holdReleaseConfirmParametersSchema,
  type HoldReleaseConfirmResult,
  type HoldReleasePreviewParameters,
  holdReleasePreviewParametersSchema,
  type HoldReleasePreviewResult,
  holdSchema,
  type HoldSession,
  type HoldTarget,
} from "@maiaos/protocol";
