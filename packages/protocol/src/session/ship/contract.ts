import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  MAX_SHIP_BODY_BYTES as maximumShipBodyBytes,
  MAX_SHIP_MESSAGE_BYTES as maximumShipMessageBytes,
  MAX_SHIP_TITLE_BYTES as maximumShipTitleBytes,
  sessionGitShipConfirmParametersEffectSchema,
  sessionGitShipConfirmResultEffectSchema,
  sessionGitShipPreviewParametersEffectSchema,
  sessionGitShipPreviewResultEffectSchema,
} from "./effect-schema.js";

export const MAX_SHIP_MESSAGE_BYTES: number = maximumShipMessageBytes;
export const MAX_SHIP_TITLE_BYTES: number = maximumShipTitleBytes;
export const MAX_SHIP_BODY_BYTES: number = maximumShipBodyBytes;

export const sessionGitShipPreviewParametersSchema = makeEffectRuntimeSchema(
  sessionGitShipPreviewParametersEffectSchema,
);
export type SessionGitShipPreviewParameters = InferRuntimeSchema<
  typeof sessionGitShipPreviewParametersSchema
>;
export const sessionGitShipPreviewResultSchema = makeEffectRuntimeSchema(
  sessionGitShipPreviewResultEffectSchema,
);
export type SessionGitShipPreviewResult = InferRuntimeSchema<
  typeof sessionGitShipPreviewResultSchema
>;
export const sessionGitShipConfirmParametersSchema = makeEffectRuntimeSchema(
  sessionGitShipConfirmParametersEffectSchema,
);
export type SessionGitShipConfirmParameters = InferRuntimeSchema<
  typeof sessionGitShipConfirmParametersSchema
>;
export const sessionGitShipConfirmResultSchema = makeEffectRuntimeSchema(
  sessionGitShipConfirmResultEffectSchema,
);
export type SessionGitShipConfirmResult = InferRuntimeSchema<
  typeof sessionGitShipConfirmResultSchema
>;
/** Either ship result, as the Node answers it. */
export type SessionGitShipResult =
  SessionGitShipConfirmResult | SessionGitShipPreviewResult;
/** Either ship request, as the Node takes it. */
export type SessionGitShipRequest =
  | {
      readonly method: "session.git.ship.confirm";
      readonly parameters: SessionGitShipConfirmParameters;
    }
  | {
      readonly method: "session.git.ship.preview";
      readonly parameters: SessionGitShipPreviewParameters;
    };
