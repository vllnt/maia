import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../../runtime-schema/index.js";

import {
  connectionModelDisplayNameEffectSchema,
  connectionModelIdEffectSchema,
  isEndpointBaseUrl as endpointBaseUrl,
  isGatewayKeyEnvironment as gatewayKeyEnvironment,
  isLoopbackGatewayBaseUrl as loopbackGatewayBaseUrl,
  MAX_CONNECTION_MODELS as maximumModels,
  MAX_GATEWAY_BASE_URL_LENGTH as maximumBaseUrlLength,
} from "./effect-schema.js";

export const connectionModelDisplayNameSchema = makeEffectRuntimeSchema(
  connectionModelDisplayNameEffectSchema,
);
export type ConnectionModelDisplayName = InferRuntimeSchema<
  typeof connectionModelDisplayNameSchema
>;
export const connectionModelIdSchema = makeEffectRuntimeSchema(
  connectionModelIdEffectSchema,
);
export type ConnectionModelId = InferRuntimeSchema<
  typeof connectionModelIdSchema
>;
export const MAX_CONNECTION_MODELS: number = maximumModels;
export const MAX_GATEWAY_BASE_URL_LENGTH: number = maximumBaseUrlLength;
/** Whether a model endpoint's base URL is one Maia passes on; see `isEndpointBaseUrl` in the gateway schema. */
export const isEndpointBaseUrl: (value: string) => boolean = endpointBaseUrl;
/** Whether a gateway base URL is on the Node's own loopback; see `isLoopbackGatewayBaseUrl` in the gateway schema. */
export const isLoopbackGatewayBaseUrl: (value: string) => boolean =
  loopbackGatewayBaseUrl;
/** Whether a name is a Node variable a gateway's key may live in: `MAIA_GATEWAY_API_KEY` or one with an upper-case suffix. */
export const isGatewayKeyEnvironment: (value: unknown) => boolean =
  gatewayKeyEnvironment;
