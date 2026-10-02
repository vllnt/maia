import * as Schema from "effect/Schema";

import { connectionRequestEffectSchema as vendorAccountRequests } from "./request-effect-schema.js";
import { connectionResultEffectSchema as vendorAccountResults } from "./result-effect-schema.js";
import {
  connectionSystemRequestEffectSchema,
  connectionSystemResultEffectSchema,
} from "./system-effect-schema.js";

export { connectionModelIdEffectSchema } from "./gateway-effect-schema.js";
export const connectionRequestEffectSchema = Schema.Union([
  ...vendorAccountRequests.members,
  ...connectionSystemRequestEffectSchema.members,
]);
export const connectionResultEffectSchema = Schema.Union([
  ...vendorAccountResults.members,
  ...connectionSystemResultEffectSchema.members,
]);
