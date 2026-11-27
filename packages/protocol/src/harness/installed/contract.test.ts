import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import { localNodeRequestPayloadSchema } from "../../local-node/index.js";

import {
  INSTALLED_HARNESS_LIST_SCHEMA_VERSION,
  installedHarnessListParametersSchema,
  installedHarnessListResultSchema,
} from "./contract.js";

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

const listResult = {
  items: [
    detectedItem(catalog[0]),
    absentItem(catalog[1], "not_detected", "executable_not_found"),
    absentItem(catalog[2], "unsupported", "platform_unsupported"),
    absentItem(catalog[3], "indeterminate", "deadline_exceeded"),
    absentItem(catalog[4], "not_detected", "executable_not_found"),
  ],
  method: "harness.installed.list",
  schemaVersion: INSTALLED_HARNESS_LIST_SCHEMA_VERSION,
} as const;

const resultWith = (
  index: number,
  item: ReturnType<typeof absentItem> | ReturnType<typeof detectedItem>,
) => ({
  ...listResult,
  items: catalog.map((_entry, entryIndex) =>
    entryIndex === index ? item : listResult.items[entryIndex],
  ),
});

describe("installed harness list contract", () => {
  it("accepts exact empty parameters and the five-item catalog result", () => {
    expect(installedHarnessListParametersSchema.parse({})).toEqual({});
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "harness.installed.list",
        parameters: {},
      }),
    ).toEqual({
      method: "harness.installed.list",
      parameters: {},
    });
    expect(installedHarnessListResultSchema.parse(listResult)).toEqual(
      listResult,
    );
    expect(INSTALLED_HARNESS_LIST_SCHEMA_VERSION).toBe(2);
  });

  it("projects the list as a read the CLI and a paired client both call", () => {
    const operation = MAIA_FEATURE_OPERATIONS.find(
      (candidate) => candidate.method === "harness.installed.list",
    );
    expect([
      operation?.policy.risk,
      operation?.projections.cli,
      operation?.projections.paired,
    ]).toEqual(["read", true, true]);
  });

  it("accepts every truthful status and reason pair at every catalog position", () => {
    expect(
      catalog.flatMap((entry, index) => [
        installedHarnessListResultSchema.safeParse(
          resultWith(index, detectedItem(entry)),
        ).success,
        ...truthfulAbsentPairs.map(
          ([status, reason]) =>
            installedHarnessListResultSchema.safeParse(
              resultWith(index, absentItem(entry, status, reason)),
            ).success,
        ),
      ]),
    ).toEqual(
      catalog.flatMap(() => [true, ...truthfulAbsentPairs.map(() => true)]),
    );
  });

  it("rejects the six N1-impossible status and reason pairs", () => {
    expect(
      impossiblePairs.map(
        ([status, reason]) =>
          installedHarnessListResultSchema.safeParse(
            resultWith(1, absentItem(catalog[1], status, reason)),
          ).success,
      ),
    ).toEqual(impossiblePairs.map(() => false));
    expect(
      impossiblePairs.map(
        ([status, reason]) =>
          installedHarnessListResultSchema.safeParse(
            resultWith(3, absentItem(catalog[3], status, reason)),
          ).success,
      ),
    ).toEqual(impossiblePairs.map(() => false));
  });

  it("rejects unknown properties, extra parameters, and schema drift", () => {
    expect(
      installedHarnessListParametersSchema.safeParse({ unexpected: true })
        .success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "harness.installed.list",
        parameters: { path: "/usr/bin" },
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        unexpected: true,
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          { ...listResult.items[0], executablePath: "/usr/bin/codex" },
          listResult.items[1],
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        schemaVersion: 3,
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        method: "runtime.probe",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown, duplicate, reordered, missing, and extra catalog IDs", () => {
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          { ...listResult.items[0], harnessId: "claude" },
          listResult.items[1],
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          detectedItem(catalog[1]),
          listResult.items[1],
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          listResult.items[1],
          listResult.items[0],
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: listResult.items.slice(0, 4),
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          ...listResult.items,
          absentItem(
            { displayName: "Pi", harnessId: "pi" },
            "not_detected",
            "executable_not_found",
          ),
        ],
      }).success,
    ).toBe(false);
  });

  it("rejects inconsistent detected, status, reason, and authority flags", () => {
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          { ...listResult.items[0], detected: false },
          listResult.items[1],
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          { ...listResult.items[1], detected: true },
          listResult.items[1],
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          {
            ...listResult.items[0],
            reason: "executable_not_found",
          },
          listResult.items[1],
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          listResult.items[0],
          {
            authorized: false,
            detected: false,
            displayName: "Grok",
            harnessId: "grok",
            selected: false,
            status: "not_detected",
          },
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          { ...listResult.items[0], selected: true },
          listResult.items[1],
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          { ...listResult.items[0], authorized: true },
          listResult.items[1],
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          { ...listResult.items[0], displayName: "Grok" },
          listResult.items[1],
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
    expect(
      installedHarnessListResultSchema.safeParse({
        ...listResult,
        items: [
          listResult.items[0],
          { ...listResult.items[1], reason: "timeout" },
          listResult.items[2],
          listResult.items[3],
        ],
      }).success,
    ).toBe(false);
  });
});
