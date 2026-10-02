import * as Schema from "effect/Schema";

import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

const MAX_CAPABILITY_COUNT = 256;

const capabilityNameEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, 128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u),
);

export const capabilityNameSchema = makeEffectRuntimeSchema(
  capabilityNameEffectSchema,
);

const capabilityDescriptorEffectSchema = Schema.Struct({
  name: capabilityNameEffectSchema,
  version: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(65_535),
  ),
});

export const capabilityDescriptorSchema = makeEffectRuntimeSchema(
  capabilityDescriptorEffectSchema,
);

export type CapabilityDescriptor = InferRuntimeSchema<
  typeof capabilityDescriptorSchema
>;

const capabilityListEffectSchema = Schema.Array(
  capabilityDescriptorEffectSchema,
).check(
  Schema.isMaxLength(MAX_CAPABILITY_COUNT),
  Schema.makeFilter((capabilities) => {
    const seenNames = new Set<string>();
    return capabilities.flatMap((capability, index): Schema.FilterIssue[] => {
      if (seenNames.has(capability.name)) {
        return [
          {
            issue: `Duplicate capability name: ${capability.name}`,
            path: [index, "name"],
          },
        ];
      }
      seenNames.add(capability.name);
      return [];
    });
  }),
);

export const capabilityListSchema = makeEffectRuntimeSchema(
  capabilityListEffectSchema,
);
