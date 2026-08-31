import { Effect, Schema } from "effect";

import {
  gateBoundedPlainData,
  plainDataShape,
} from "./built-session-structural-gate.js";

const identitySchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
);
const monotonicSchema = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));
const ownerKindSchema = Schema.Literals([
  "built-session-cli",
  "built-session-node",
]);

export const builtSessionBoundaryHandleSchema = Schema.Struct({
  authorityId: identitySchema,
  boundaryId: identitySchema,
  controllerId: identitySchema,
  deadline: monotonicSchema,
  invocationId: identitySchema,
  openedAt: monotonicSchema,
  ownerKind: ownerKindSchema,
  providerName: identitySchema,
  providerVersion: identitySchema,
  sessionAuthorityId: identitySchema,
  treeId: identitySchema,
});

export type BuiltSessionBoundHandle =
  typeof builtSessionBoundaryHandleSchema.Type;

const decodeOptions = { onExcessProperty: "error" } as const;
const boundaryHandleShape = plainDataShape.record({
  authorityId: undefined,
  boundaryId: undefined,
  controllerId: undefined,
  deadline: undefined,
  invocationId: undefined,
  openedAt: undefined,
  ownerKind: undefined,
  providerName: undefined,
  providerVersion: undefined,
  sessionAuthorityId: undefined,
  treeId: undefined,
});

export const decodeBoundaryHandle = (input: unknown) =>
  gateBoundedPlainData(input, boundaryHandleShape).pipe(
    Effect.flatMap((plain) =>
      Schema.decodeUnknownEffect(
        builtSessionBoundaryHandleSchema,
        decodeOptions,
      )(plain),
    ),
  );
