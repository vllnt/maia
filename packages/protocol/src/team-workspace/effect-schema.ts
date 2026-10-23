import * as Schema from "effect/Schema";

import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import {
  protocolIdentifierEffectSchema as identifier,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import { hasControlCharacter } from "../envelope/index.js";

import {
  MAX_TEAM_WORKSPACE_BOOTSTRAP_NAME_BYTES,
  TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD,
  TEAM_WORKSPACE_BOOTSTRAP_AUTHORITY_SOURCE,
  TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_METHOD,
  TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_TTL_MILLISECONDS,
  TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
  TEAM_WORKSPACE_BOOTSTRAP_TARGET_TYPE,
} from "./policy.js";

const utf8 = new TextEncoder();

const isBootstrapName = (value: string): boolean =>
  value.isWellFormed() &&
  value === value.normalize("NFC") &&
  value === value.trim() &&
  !hasControlCharacter(value) &&
  utf8.encode(value).byteLength <= MAX_TEAM_WORKSPACE_BOOTSTRAP_NAME_BYTES;

const nameEffectSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.makeFilter(isBootstrapName, {
    expected:
      "NFC text without control characters or edge whitespace of 1 to 160 UTF-8 bytes",
  }),
);

const digestEffectSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
);

const schemaVersionEffectSchema = Schema.Literal(
  TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
);

const intentFields = {
  commandId: identifier,
  expectedBootstrapRevision: Schema.Literal("0"),
  ownerDisplayName: nameEffectSchema,
  schemaVersion: schemaVersionEffectSchema,
  workspaceName: nameEffectSchema,
};

const reservedFields = {
  clientId: identifier,
  deviceId: identifier,
  nodeId: identifier,
  teamWorkspaceId: identifier,
  userId: identifier,
};

export const teamWorkspaceBootstrapPreviewParametersEffectSchema =
  Schema.Struct(intentFields);

export const teamWorkspaceBootstrapApplyParametersEffectSchema = Schema.Struct({
  ...intentFields,
  inputDigest: digestEffectSchema,
  previewId: identifier,
});

const reservedIdentifiersAreDistinct = (
  value: Readonly<Record<keyof typeof reservedFields, string>> & {
    readonly previewId: string;
  },
): boolean =>
  new Set([
    value.clientId,
    value.deviceId,
    value.nodeId,
    value.previewId,
    value.teamWorkspaceId,
    value.userId,
  ]).size === 6;

const previewLivesTwoMinutes = (value: {
  readonly expiresAt: string;
  readonly issuedAt: string;
}): boolean =>
  Date.parse(value.expiresAt) - Date.parse(value.issuedAt) ===
  TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_TTL_MILLISECONDS;

export const teamWorkspaceBootstrapPreviewResultEffectSchema = Schema.Struct({
  ...reservedFields,
  authoritySource: Schema.Literal(TEAM_WORKSPACE_BOOTSTRAP_AUTHORITY_SOURCE),
  commandId: identifier,
  expectedBootstrapRevision: Schema.Literal("0"),
  expiresAt: recordedAtEffectSchema,
  inputDigest: digestEffectSchema,
  issuedAt: recordedAtEffectSchema,
  method: Schema.Literal(TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_METHOD),
  nodeEpoch: identifier,
  previewId: identifier,
  releaseQualified: Schema.Literal(false),
  role: Schema.Literal("owner"),
  schemaVersion: schemaVersionEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      reservedIdentifiersAreDistinct(value) && previewLivesTwoMinutes(value),
    {
      expected:
        "six distinct reserved identifiers and a preview that lives two minutes",
    },
  ),
);

const applyResultStructEffectSchema = Schema.Struct({
  ...reservedFields,
  authoritySource: Schema.Literal(TEAM_WORKSPACE_BOOTSTRAP_AUTHORITY_SOURCE),
  bootstrapRevision: Schema.Literal("1"),
  commandId: identifier,
  delivery: Schema.Literals(["new", "duplicate"]),
  inputDigest: digestEffectSchema,
  method: Schema.Literal(TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD),
  previewId: identifier,
  receipt: commandReceiptEffectSchema,
  releaseQualified: Schema.Literal(false),
  role: Schema.Literal("owner"),
  schemaVersion: schemaVersionEffectSchema,
});

const receiptMatchesBootstrap = (
  value: typeof applyResultStructEffectSchema.Type,
): boolean =>
  value.receipt.actorId === value.userId &&
  value.receipt.aggregateRevision === value.bootstrapRevision &&
  value.receipt.commandId === value.commandId &&
  value.receipt.method === value.method &&
  value.receipt.target.id === value.nodeId &&
  value.receipt.target.type === TEAM_WORKSPACE_BOOTSTRAP_TARGET_TYPE &&
  value.receipt.createdAt === value.receipt.updatedAt;

export const teamWorkspaceBootstrapApplyResultEffectSchema =
  applyResultStructEffectSchema.check(
    Schema.makeFilter(
      (value) =>
        reservedIdentifiersAreDistinct(value) && receiptMatchesBootstrap(value),
      {
        expected:
          "six distinct reserved identifiers and the exact Control Node bootstrap receipt",
      },
    ),
  );

export const teamWorkspaceRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal(TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_METHOD),
    parameters: teamWorkspaceBootstrapPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal(TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD),
    parameters: teamWorkspaceBootstrapApplyParametersEffectSchema,
  }),
]);

export const teamWorkspaceResultEffectSchema = Schema.Union([
  teamWorkspaceBootstrapPreviewResultEffectSchema,
  teamWorkspaceBootstrapApplyResultEffectSchema,
]);
