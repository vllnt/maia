import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  nodeApiAuthenticationEffectSchema,
  nodeApiConnectionDescriptorEffectSchema,
  nodeApiEndpointEffectSchema,
  nodeApiLoopbackEndpointEffectSchema,
  nodeApiReadyRecordEffectSchema,
} from "./effect-schema.js";

/**
 * Where a client finds the Node API and how it authenticates: the endpoint,
 * the ready record the Node writes once it listens, and the connection
 * descriptor a client reads them from.
 */
export const nodeApiAuthenticationSchema = makeEffectRuntimeSchema(
  nodeApiAuthenticationEffectSchema,
);
export type NodeApiAuthentication = InferRuntimeSchema<
  typeof nodeApiAuthenticationSchema
>;

export const nodeApiEndpointSchema = makeEffectRuntimeSchema(
  nodeApiEndpointEffectSchema,
);
export type NodeApiEndpoint = InferRuntimeSchema<typeof nodeApiEndpointSchema>;

/** The endpoint of a Session, which reaches its Node on loopback alone. */
export const nodeApiLoopbackEndpointSchema = makeEffectRuntimeSchema(
  nodeApiLoopbackEndpointEffectSchema,
);

export const nodeApiReadyRecordSchema = makeEffectRuntimeSchema(
  nodeApiReadyRecordEffectSchema,
);
export type NodeApiReadyRecord = InferRuntimeSchema<
  typeof nodeApiReadyRecordSchema
>;

export const nodeApiConnectionDescriptorSchema = makeEffectRuntimeSchema(
  nodeApiConnectionDescriptorEffectSchema,
);
export type NodeApiConnectionDescriptor = InferRuntimeSchema<
  typeof nodeApiConnectionDescriptorSchema
>;
