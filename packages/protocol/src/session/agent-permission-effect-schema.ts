import * as Schema from "effect/Schema";

import { agentDefinitionReferenceEffectSchema } from "../agent/reference-effect-schema.js";
import { aggregateRevisionEffectSchema } from "../aggregate/revision-effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import {
  LOCAL_NODE_METHOD_EXPOSURE,
  LOCAL_NODE_REQUEST_METHODS,
} from "../local-node/methods.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

const operationIds = Schema.Array(
  Schema.Literals(LOCAL_NODE_REQUEST_METHODS),
).check(
  Schema.isLengthBetween(1, 32),
  Schema.makeFilter((ids) =>
    ids.every((id) => LOCAL_NODE_METHOD_EXPOSURE[id] === "eligible"),
  ),
);
const canonicalOperationIds = operationIds.check(
  Schema.makeFilter((ids) =>
    ids.every((id, index) => index === 0 || (ids[index - 1] ?? "") < id),
  ),
);
const scope = {
  definitionRef: agentDefinitionReferenceEffectSchema,
  expectedSessionRevision: aggregateRevisionEffectSchema,
  expectedWorkspaceRevision: aggregateRevisionEffectSchema,
  operationIds,
  sessionId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
};
const proof = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u));
export const agentPermissionPreviewParametersEffectSchema = Schema.Struct({
  ...scope,
  commandId: protocolIdentifierEffectSchema,
});
export const agentPermissionConfirmParametersEffectSchema = Schema.Struct({
  ...scope,
  commandId: protocolIdentifierEffectSchema,
  inputDigest: digest,
  proof,
});
export const agentPermissionPreviewResultEffectSchema = Schema.Struct({
  ...scope,
  actorId: protocolIdentifierEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  expiresAt: recordedAtEffectSchema,
  inputDigest: digest,
  issuedAt: recordedAtEffectSchema,
  method: Schema.Literal("session.agent-permission.preview"),
  operationIds: canonicalOperationIds,
  proof,
}).check(
  Schema.makeFilter(
    (preview) => Date.parse(preview.issuedAt) < Date.parse(preview.expiresAt),
  ),
);
export const agentPermissionGrantEffectSchema = Schema.Struct({
  ...scope,
  actorId: protocolIdentifierEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  grantedAt: recordedAtEffectSchema,
  inputDigest: digest,
  operationIds: canonicalOperationIds,
  revision: Schema.Literal("1"),
});
export const agentPermissionConfirmResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  grant: agentPermissionGrantEffectSchema,
  method: Schema.Literal("session.agent-permission.confirm"),
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.state === "succeeded" &&
      result.receipt.actorId === result.grant.actorId &&
      result.receipt.commandId === result.grant.commandId &&
      result.receipt.method === result.method &&
      result.receipt.target.type === "session-agent-permission" &&
      result.receipt.target.id === result.grant.sessionId &&
      result.receipt.aggregateRevision === result.grant.revision,
  ),
);
export const agentPermissionRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("session.agent-permission.preview"),
    parameters: agentPermissionPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.agent-permission.confirm"),
    parameters: agentPermissionConfirmParametersEffectSchema,
  }),
]);
export const agentPermissionResultEffectSchema = Schema.Union([
  agentPermissionPreviewResultEffectSchema,
  agentPermissionConfirmResultEffectSchema,
]);
