import * as Schema from "effect/Schema";

import { EXECUTOR_IDS } from "../../executor/index.js";

import { INSTALLED_HARNESS_LIST_SCHEMA_VERSION } from "./version.js";

/** The harness CLIs the inventory lists; Pi shares its id with the Pi executor. */
type InventoryHarnessId =
  "codex" | "cursor" | "grok" | "mistral-vibe" | typeof EXECUTOR_IDS.pi;

const emptyParametersEffectSchema = Schema.Record(Schema.String, Schema.Never);

const installedHarnessItemFields = {
  authorized: Schema.Literal(false),
  selected: Schema.Literal(false),
} as const;

const installedHarnessItemIdentity = <
  THarnessId extends InventoryHarnessId,
  TDisplayName extends "Codex" | "Cursor" | "Grok" | "Mistral Vibe" | "Pi",
>(
  harnessId: THarnessId,
  displayName: TDisplayName,
) =>
  ({
    ...installedHarnessItemFields,
    displayName: Schema.Literal(displayName),
    harnessId: Schema.Literal(harnessId),
  }) as const;

const indeterminateInstalledHarnessItemEffectSchema = <
  THarnessId extends InventoryHarnessId,
  TDisplayName extends "Codex" | "Cursor" | "Grok" | "Mistral Vibe" | "Pi",
>(
  harnessId: THarnessId,
  displayName: TDisplayName,
) =>
  Schema.Struct({
    ...installedHarnessItemIdentity(harnessId, displayName),
    detected: Schema.Literal(false),
    reason: Schema.Literals([
      "deadline_exceeded",
      "path_invalid",
      "path_unsafe",
      "permission_denied",
    ]),
    status: Schema.Literal("indeterminate"),
  });

const installedHarnessInventoryItemEffectSchema = <
  THarnessId extends InventoryHarnessId,
  TDisplayName extends "Codex" | "Cursor" | "Grok" | "Mistral Vibe" | "Pi",
>(
  harnessId: THarnessId,
  displayName: TDisplayName,
) => {
  const identity = installedHarnessItemIdentity(harnessId, displayName);
  return Schema.Union([
    Schema.Struct({
      ...identity,
      detected: Schema.Literal(true),
      status: Schema.Literal("detected"),
    }),
    Schema.Struct({
      ...identity,
      detected: Schema.Literal(false),
      reason: Schema.Literal("executable_not_found"),
      status: Schema.Literal("not_detected"),
    }),
    Schema.Struct({
      ...identity,
      detected: Schema.Literal(false),
      reason: Schema.Literal("platform_unsupported"),
      status: Schema.Literal("unsupported"),
    }),
    indeterminateInstalledHarnessItemEffectSchema(harnessId, displayName),
  ]);
};

export const installedHarnessListParametersEffectSchema =
  emptyParametersEffectSchema;

export const installedHarnessListItemsEffectSchema = Schema.Tuple([
  installedHarnessInventoryItemEffectSchema("codex", "Codex"),
  installedHarnessInventoryItemEffectSchema("cursor", "Cursor"),
  installedHarnessInventoryItemEffectSchema("grok", "Grok"),
  installedHarnessInventoryItemEffectSchema("mistral-vibe", "Mistral Vibe"),
  installedHarnessInventoryItemEffectSchema(EXECUTOR_IDS.pi, "Pi"),
]);

export const installedHarnessListResultEffectSchema = Schema.Struct({
  items: installedHarnessListItemsEffectSchema,
  method: Schema.Literal("harness.installed.list"),
  schemaVersion: Schema.Literal(INSTALLED_HARNESS_LIST_SCHEMA_VERSION),
});

export const installedHarnessRequestPayloadEffectSchema = Schema.Struct({
  method: Schema.Literal("harness.installed.list"),
  parameters: installedHarnessListParametersEffectSchema,
});
