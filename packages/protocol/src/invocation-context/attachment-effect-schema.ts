import * as Schema from "effect/Schema";

import { protocolIdentifierEffectSchema } from "../envelope/envelope-effect-schema.js";
import { recordedAtEffectSchema } from "../temporal/recorded-at.js";

import { MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS } from "./policy.js";
import { INVOCATION_CONTEXT_SCHEMA_VERSION } from "./version.js";

const allowedActionEffectSchema = Schema.String.check(
  Schema.isLengthBetween(1, 64),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u),
);

const allowedActionsEffectSchema = Schema.Array(
  allowedActionEffectSchema,
).check(
  Schema.isMaxLength(MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS),
  Schema.makeFilter((actions) => new Set(actions).size === actions.length, {
    expected: "unique Invocation attachment allowed actions",
  }),
);

const revisionEffectSchema = Schema.String.check(
  Schema.isLengthBetween(1, 19),
  Schema.isPattern(/^[1-9]\d*$/u),
);

const credentialDigestEffectSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/u),
);

export const invocationSessionAttachmentEffectSchema = Schema.Struct({
  allowedActions: allowedActionsEffectSchema,
  attachmentId: protocolIdentifierEffectSchema,
  expiresAt: recordedAtEffectSchema,
  issuedAt: recordedAtEffectSchema,
  processOwnerId: protocolIdentifierEffectSchema,
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(INVOCATION_CONTEXT_SCHEMA_VERSION),
  sessionId: protocolIdentifierEffectSchema,
  state: Schema.Literals(["active", "expired", "revoked"]),
  workspaceId: protocolIdentifierEffectSchema,
});

export const invocationSessionAttachmentIssueEffectSchema = Schema.Struct({
  allowedActions: allowedActionsEffectSchema,
  credentialDigest: credentialDigestEffectSchema,
  expiresAt: recordedAtEffectSchema,
  processOwnerId: protocolIdentifierEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});
