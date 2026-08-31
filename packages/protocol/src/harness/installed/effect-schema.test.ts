import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import {
  installedHarnessListItemsEffectSchema,
  installedHarnessListParametersEffectSchema,
  installedHarnessListResultEffectSchema,
  installedHarnessRequestPayloadEffectSchema,
} from "./effect-schema.js";

const strictOptions = {
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
} as const;

const decode = <TSchema extends Schema.ConstraintDecoder<unknown>>(
  schema: TSchema,
  input: unknown,
) => Schema.decodeUnknownResult(schema, strictOptions)(input);

const succeeds = (result: ReturnType<typeof decode>) =>
  Result.isSuccess(result);

const catalog = [
  { displayName: "Codex", harnessId: "codex" },
  { displayName: "Cursor", harnessId: "cursor" },
  { displayName: "Grok", harnessId: "grok" },
  { displayName: "Mistral Vibe", harnessId: "mistral-vibe" },
  { displayName: "Pi", harnessId: "pi" },
] as const;

const detectedItem = (item: (typeof catalog)[number]) =>
  ({
    authorized: false,
    detected: true,
    displayName: item.displayName,
    harnessId: item.harnessId,
    selected: false,
    status: "detected",
  }) as const;

const absentItem = (
  item: (typeof catalog)[number],
  status: "indeterminate" | "not_detected" | "unsupported",
  reason:
    | "deadline_exceeded"
    | "executable_not_found"
    | "path_invalid"
    | "path_unsafe"
    | "permission_denied"
    | "platform_unsupported",
) =>
  ({
    authorized: false,
    detected: false,
    displayName: item.displayName,
    harnessId: item.harnessId,
    reason,
    selected: false,
    status,
  }) as const;

const truthfulAbsentPairs = [
  ["not_detected", "executable_not_found"],
  ["unsupported", "platform_unsupported"],
  ["indeterminate", "deadline_exceeded"],
  ["indeterminate", "path_invalid"],
  ["indeterminate", "path_unsafe"],
  ["indeterminate", "permission_denied"],
] as const;

const impossiblePairs = [
  ["not_detected", "platform_unsupported"],
  ["not_detected", "path_invalid"],
  ["unsupported", "executable_not_found"],
  ["unsupported", "deadline_exceeded"],
  ["indeterminate", "executable_not_found"],
  ["indeterminate", "platform_unsupported"],
] as const;

const catalogItems = [
  detectedItem(catalog[0]),
  absentItem(catalog[1], "not_detected", "executable_not_found"),
  absentItem(catalog[2], "unsupported", "platform_unsupported"),
  absentItem(catalog[3], "indeterminate", "path_invalid"),
  absentItem(catalog[4], "not_detected", "executable_not_found"),
] as const;

const itemsWith = (
  index: number,
  item: ReturnType<typeof absentItem> | ReturnType<typeof detectedItem>,
) =>
  catalog.map((_entry, entryIndex) =>
    entryIndex === index ? item : catalogItems[entryIndex],
  ) as unknown as typeof catalogItems;

describe("installed harness list Effect schemas", () => {
  it("decodes the exact empty object and five-element catalog tuple", () => {
    expect(
      succeeds(decode(installedHarnessListParametersEffectSchema, {})),
    ).toBe(true);
    expect(
      succeeds(decode(installedHarnessListItemsEffectSchema, catalogItems)),
    ).toBe(true);
    expect(
      succeeds(
        decode(installedHarnessRequestPayloadEffectSchema, {
          method: "harness.installed.list",
          parameters: {},
        }),
      ),
    ).toBe(true);
    expect(
      succeeds(
        decode(installedHarnessListResultEffectSchema, {
          items: catalogItems,
          method: "harness.installed.list",
          schemaVersion: 2,
        }),
      ),
    ).toBe(true);
  });

  it("rejects Effect empty-struct and excess-property traps", () => {
    expect(
      succeeds(decode(installedHarnessListParametersEffectSchema, [])),
    ).toBe(false);
    expect(
      succeeds(
        decode(installedHarnessListParametersEffectSchema, {
          unexpected: true,
        }),
      ),
    ).toBe(false);
    expect(
      succeeds(
        decode(installedHarnessListItemsEffectSchema, [
          catalogItems[0],
          catalogItems[1],
          catalogItems[2],
        ]),
      ),
    ).toBe(false);
    expect(
      succeeds(
        decode(installedHarnessListItemsEffectSchema, [
          ...catalogItems,
          catalogItems[3],
        ]),
      ),
    ).toBe(false);
    expect(
      succeeds(
        decode(installedHarnessListResultEffectSchema, {
          items: catalogItems,
          method: "harness.installed.list",
          schemaVersion: 2,
          selected: false,
        }),
      ),
    ).toBe(false);
  });

  it("accepts every truthful status and reason pair at every catalog position", () => {
    expect(
      catalog.flatMap((entry, index) => [
        succeeds(
          decode(
            installedHarnessListItemsEffectSchema,
            itemsWith(index, detectedItem(entry)),
          ),
        ),
        ...truthfulAbsentPairs.map(([status, reason]) =>
          succeeds(
            decode(
              installedHarnessListItemsEffectSchema,
              itemsWith(index, absentItem(entry, status, reason)),
            ),
          ),
        ),
      ]),
    ).toEqual(
      catalog.flatMap(() => [true, ...truthfulAbsentPairs.map(() => true)]),
    );
  });

  it("rejects the six N1-impossible status and reason pairs", () => {
    expect(
      impossiblePairs.map(([status, reason]) =>
        succeeds(
          decode(
            installedHarnessListItemsEffectSchema,
            itemsWith(1, absentItem(catalog[1], status, reason)),
          ),
        ),
      ),
    ).toEqual(impossiblePairs.map(() => false));
    expect(
      impossiblePairs.map(([status, reason]) =>
        succeeds(
          decode(installedHarnessListResultEffectSchema, {
            items: itemsWith(3, absentItem(catalog[3], status, reason)),
            method: "harness.installed.list",
            schemaVersion: 2,
          }),
        ),
      ),
    ).toEqual(impossiblePairs.map(() => false));
  });
});
