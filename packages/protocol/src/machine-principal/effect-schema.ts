import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema,
} from "../envelope/effect-schema.js";

import {
  MAX_MACHINE_CAPABILITY_CODE_LENGTH,
  MAX_MACHINE_GRANT_CAPABILITIES,
  MAX_MACHINE_GRANTS,
  MAX_MACHINE_IDENTIFIER_LENGTH,
} from "./policy.js";

const isNotAll = (value: string): boolean => value.toLowerCase() !== "all";

const isUnique = (values: readonly string[]): boolean =>
  new Set(values).size === values.length;

const notAllEffectSchema = Schema.makeFilter(isNotAll, {
  expected: "an exact target, never the literal all",
});

const machineIdentifierEffectSchema = protocolIdentifierEffectSchema.check(
  Schema.isMaxLength(MAX_MACHINE_IDENTIFIER_LENGTH),
);

const capabilityCodeEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_MACHINE_CAPABILITY_CODE_LENGTH),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u),
  notAllEffectSchema,
);

const machineGrantEffectSchema = Schema.Struct({
  capabilities: Schema.Array(capabilityCodeEffectSchema).check(
    Schema.isBetweenLength(1, MAX_MACHINE_GRANT_CAPABILITIES),
    Schema.makeFilter(isUnique, { expected: "unique capability codes" }),
  ),
  projectId: machineIdentifierEffectSchema.check(notAllEffectSchema),
});

const projectIdsAreUnique = (
  grants: readonly (typeof machineGrantEffectSchema.Type)[],
): boolean => isUnique(grants.map((grant) => grant.projectId));

export const machinePrincipalEffectSchema = Schema.Struct({
  audience: machineIdentifierEffectSchema,
  certificateFingerprint: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  grants: Schema.Array(machineGrantEffectSchema).check(
    Schema.isMaxLength(MAX_MACHINE_GRANTS),
    Schema.makeFilter(projectIdsAreUnique, {
      expected: "at most one grant per Project",
    }),
  ),
  registrationIncarnation: protocolIdentifierEffectSchema,
  revocationRevision: aggregateRevisionEffectSchema,
});
