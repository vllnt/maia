import * as Schema from "effect/Schema";

import {
  connectionAccessRequestEffectSchema,
  connectionAccessResultEffectSchema,
} from "./access-effect-schema.js";
import {
  connectionExecutorsRequestEffectSchema,
  connectionExecutorsResultEffectSchema,
} from "./executors-effect-schema.js";
import { connectionRequestEffectSchema as vendorAccountRequests } from "./request-effect-schema.js";
import { connectionResultEffectSchema as vendorAccountResults } from "./result-effect-schema.js";
import {
  connectionSystemRequestEffectSchema,
  connectionSystemResultEffectSchema,
} from "./system-effect-schema.js";

export { connectionModelIdEffectSchema } from "./gateway-effect-schema.js";
export {
  connectionAbsolutePathEffectSchema,
  connectionExecutorEffectSchema,
} from "./request-effect-schema.js";
export {
  digestEffectSchema as connectionDigestEffectSchema,
  proofEffectSchema as connectionProofEffectSchema,
  versionEffectSchema as connectionVersionEffectSchema,
} from "./system-effect-schema.js";
export const connectionRequestEffectSchema = Schema.Union([
  ...vendorAccountRequests.members,
  ...connectionSystemRequestEffectSchema.members,
  ...connectionAccessRequestEffectSchema.members,
  ...connectionExecutorsRequestEffectSchema.members,
]);
export const connectionResultEffectSchema = Schema.Union([
  ...vendorAccountResults.members,
  ...connectionSystemResultEffectSchema.members,
  ...connectionAccessResultEffectSchema.members,
  ...connectionExecutorsResultEffectSchema.members,
]);
