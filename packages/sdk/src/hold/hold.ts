import type {
  HoldListParameters,
  HoldListResult,
  HoldPlaceConfirmParameters,
  HoldPlaceConfirmResult,
  HoldPlacePreviewParameters,
  HoldPlacePreviewResult,
  HoldReleaseConfirmParameters,
  HoldReleaseConfirmResult,
  HoldReleasePreviewParameters,
  HoldReleasePreviewResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeHoldOperations } from "./effect.js";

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

export const makeHoldClient = (request: LocalNodeRequester): HoldClient =>
  toPromiseClient<HoldClient>(
    makeHoldOperations(fromPromiseRequester(request)),
  );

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
