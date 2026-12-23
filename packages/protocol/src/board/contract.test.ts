import { Predicate } from "effect";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { inputSchemaFor } from "../runtime-schema/effect-schema.js";

import { BOARD_ERROR_CODES } from "./contract.js";
import * as boardEffectSchemas from "./effect-schema.js";
import {
  BOARD_TASK_STATE_OF_LEDGER_STATE,
  boardActorSchema,
  boardLimitsSchema,
  boardMessageLimitRefusal,
  boardMessageSchema,
  boardPathSchema,
  boardSchema,
  boardTaskStateSchema,
  boardThreadSchema,
  DEFAULT_BOARD_LIMITS,
  MAX_BOARD_LABELS,
  MAX_BOARD_LINKS,
  MAX_BOARD_MESSAGE_BYTES,
} from "./model/index.js";

const at = "2026-11-19T10:00:00.000Z";
const person = { id: "principal_01", kind: "person" } as const;
const board = {
  createdAt: at,
  id: "board_01",
  schemaVersion: "maia.board/v1",
  workspaceId: "workspace_01",
} as const;
const thread = {
  boardId: "board_01",
  createdAt: at,
  id: "message_01",
  path: "security/triage",
  schemaVersion: "maia.board/v1",
  state: "ready",
} as const;
const message = {
  author: {
    agent: "reviewer",
    kind: "session",
    sessionId: "session_01",
    via: person,
  },
  createdAt: at,
  id: "message_01",
  labels: [{ key: "area", value: "auth" }],
  links: [{ kind: "pull_request", target: "owner/repository#12" }],
  schemaVersion: "maia.board/v1",
  text: "Review the token refresh change.",
  threadId: "message_01",
} as const;

const accepts = (
  schema: {
    readonly safeParse: (value: unknown) => { readonly success: boolean };
  },
  value: unknown,
): boolean => schema.safeParse(value).success;
const many = (count: number, make: (index: number) => unknown) =>
  Array.from({ length: count }, (_, index) => make(index));
const label = (index: number) => ({ key: `key${String(index)}`, value: "v" });
const link = (index: number) => ({
  kind: "commit",
  target: `commit${String(index)}`,
});

describe("board records", () => {
  it("accepts a board, a task thread, a plain thread and a message", () => {
    expect(boardSchema.parse(board)).toEqual(board);
    expect(boardThreadSchema.parse(thread)).toEqual(thread);
    const { state: _state, ...plain } = thread;
    expect(boardThreadSchema.parse(plain)).toEqual(plain);
    expect(boardMessageSchema.parse(message)).toEqual(message);
    const { author: _author, ...migrated } = message;
    expect(boardMessageSchema.parse(migrated)).toEqual(migrated);
  });

  it("names exactly the nine task states", () => {
    [
      "triage",
      "waiting",
      "ready",
      "claimed",
      "in_review",
      "blocked",
      "completed",
      "failed",
      "cancelled",
    ].forEach((state) => {
      expect(accepts(boardTaskStateSchema, state)).toBe(true);
    });
    ["active", "succeeded", "stopped", "", "Ready", "review"].forEach(
      (state) => {
        expect(accepts(boardTaskStateSchema, state)).toBe(false);
      },
    );
  });

  it("reads each Run ledger task state as a board task state", () => {
    expect(BOARD_TASK_STATE_OF_LEDGER_STATE).toEqual({
      active: "claimed",
      blocked: "waiting",
      ready: "ready",
      stopped: "failed",
      succeeded: "completed",
    });
    Object.values(BOARD_TASK_STATE_OF_LEDGER_STATE).forEach((state) => {
      expect(accepts(boardTaskStateSchema, state)).toBe(true);
    });
  });

  it("accepts a principal and a Session acting for a principal, and no other actor", () => {
    expect(accepts(boardActorSchema, person)).toBe(true);
    expect(accepts(boardActorSchema, { id: "bot_01", kind: "bot" })).toBe(true);
    expect(accepts(boardActorSchema, message.author)).toBe(true);
    [
      { id: "bot_01", kind: "agent" },
      { agent: "reviewer", kind: "session", sessionId: "session_01" },
      { ...message.author, via: { id: "session_01", kind: "session" } },
      { ...message.author, agent: "Reviewer" },
      { ...message.author, agent: "a".repeat(65) },
      { ...person, grants: ["manage"] },
    ].forEach((actor) => {
      expect(accepts(boardActorSchema, actor)).toBe(false);
    });
  });

  it("accepts topic paths of 1 to 4 lowercase segments", () => {
    ["dev", "security/triage", "a-b/c1/d/e"].forEach((path) => {
      expect(accepts(boardPathSchema, path)).toBe(true);
    });
    [
      "",
      "Dev",
      "/dev",
      "dev/",
      "dev//x",
      "-dev",
      "a/b/c/d/e",
      "a b",
      `a${"b".repeat(128)}`,
    ].forEach((path) => {
      expect(accepts(boardPathSchema, path)).toBe(false);
    });
  });

  it("rejects excess properties and wrong versions", () => {
    expect(accepts(boardSchema, { ...board, owner: "x" })).toBe(false);
    expect(accepts(boardThreadSchema, { ...thread, state: "active" })).toBe(
      false,
    );
    expect(accepts(boardMessageSchema, { ...message, data: {} })).toBe(false);
    expect(
      accepts(boardMessageSchema, {
        ...message,
        schemaVersion: "maia.board/v2",
      }),
    ).toBe(false);
  });
});

describe("board size limits", () => {
  it("defaults the three numeric settings and keeps every default within its ceiling", () => {
    expect(DEFAULT_BOARD_LIMITS).toEqual({
      labels: 64,
      links: 10,
      messageBytes: 16_384,
    });
    expect(boardLimitsSchema.parse(DEFAULT_BOARD_LIMITS)).toEqual(
      DEFAULT_BOARD_LIMITS,
    );
    expect(
      boardLimitsSchema.parse({
        labels: MAX_BOARD_LABELS,
        links: MAX_BOARD_LINKS,
        messageBytes: MAX_BOARD_MESSAGE_BYTES,
      }),
    ).toBeDefined();
  });

  it("accepts a setting from 1 to its ceiling and nothing outside", () => {
    const limits = { labels: 1, links: 1, messageBytes: 1 };
    expect(accepts(boardLimitsSchema, limits)).toBe(true);
    [
      { ...limits, labels: 0 },
      { ...limits, labels: MAX_BOARD_LABELS + 1 },
      { ...limits, links: 0 },
      { ...limits, links: MAX_BOARD_LINKS + 1 },
      { ...limits, messageBytes: 0 },
      { ...limits, messageBytes: MAX_BOARD_MESSAGE_BYTES + 1 },
      { ...limits, messageBytes: 1.5 },
      { labels: 1, links: 1 },
    ].forEach((value) => {
      expect(accepts(boardLimitsSchema, value)).toBe(false);
    });
  });

  it("bounds a stored message at the ceilings", () => {
    expect(
      accepts(boardMessageSchema, {
        ...message,
        text: "x".repeat(MAX_BOARD_MESSAGE_BYTES),
      }),
    ).toBe(true);
    expect(
      accepts(boardMessageSchema, {
        ...message,
        text: "x".repeat(MAX_BOARD_MESSAGE_BYTES + 1),
      }),
    ).toBe(false);
    // 2 bytes per character: within the character count, over the byte ceiling.
    expect(
      accepts(boardMessageSchema, {
        ...message,
        text: "é".repeat(MAX_BOARD_MESSAGE_BYTES / 2 + 1),
      }),
    ).toBe(false);
    expect(accepts(boardMessageSchema, { ...message, text: "" })).toBe(false);
    expect(accepts(boardMessageSchema, { ...message, text: "a\0b" })).toBe(
      false,
    );
    expect(
      accepts(boardMessageSchema, {
        ...message,
        labels: many(MAX_BOARD_LABELS, label),
      }),
    ).toBe(true);
    expect(
      accepts(boardMessageSchema, {
        ...message,
        labels: many(MAX_BOARD_LABELS + 1, label),
      }),
    ).toBe(false);
    expect(
      accepts(boardMessageSchema, {
        ...message,
        links: many(MAX_BOARD_LINKS, link),
      }),
    ).toBe(true);
    expect(
      accepts(boardMessageSchema, {
        ...message,
        links: many(MAX_BOARD_LINKS + 1, link),
      }),
    ).toBe(false);
  });

  it("refuses a message over a limit and names the limit and its value", () => {
    const fits = {
      labels: many(64, label),
      links: many(10, link),
      text: "x".repeat(16_384),
    };
    expect(
      boardMessageLimitRefusal(fits, DEFAULT_BOARD_LIMITS),
    ).toBeUndefined();
    expect(
      boardMessageLimitRefusal(
        { ...fits, text: "x".repeat(16_385) },
        DEFAULT_BOARD_LIMITS,
      ),
    ).toBe(
      "A board message passes its messageBytes limit of 16384 (got 16385).",
    );
    expect(
      boardMessageLimitRefusal(
        { ...fits, links: many(11, link) },
        DEFAULT_BOARD_LIMITS,
      ),
    ).toBe("A board message passes its links limit of 10 (got 11).");
    expect(
      boardMessageLimitRefusal(
        { ...fits, labels: many(65, label) },
        DEFAULT_BOARD_LIMITS,
      ),
    ).toBe("A board message passes its labels limit of 64 (got 65).");
  });

  it("counts UTF-8 bytes, and follows a setting rather than the default", () => {
    const text = "é".repeat(8193);
    expect(text).toHaveLength(8193);
    expect(
      boardMessageLimitRefusal(
        { labels: [], links: [], text },
        DEFAULT_BOARD_LIMITS,
      ),
    ).toContain("messageBytes limit of 16384 (got 16386)");
    const raised = { ...DEFAULT_BOARD_LIMITS, messageBytes: 32_768 };
    expect(
      boardMessageLimitRefusal({ labels: [], links: [], text }, raised),
    ).toBeUndefined();
    const lowered = { ...DEFAULT_BOARD_LIMITS, links: 2 };
    expect(
      boardMessageLimitRefusal(
        { labels: [], links: many(3, link), text: "x" },
        lowered,
      ),
    ).toContain("links limit of 2");
  });

  it("registers the refusal code", () => {
    expect(BOARD_ERROR_CODES).toEqual([
      "board_limit_exceeded",
      "board_ledger_owned",
      "board_needs_invalid",
      "board_no_ready_task",
      "board_plan_invalid",
      "board_revision_conflict",
      "board_state_conflict",
      "board_task_assigned",
      "claim_lost",
    ]);
  });
});

/** Every string and array in a generated JSON Schema, with the keywords that bound it. */
const unbounded = (node: unknown, path: string): readonly string[] => {
  if (Array.isArray(node))
    return node.flatMap((item, index) =>
      unbounded(item, `${path}[${String(index)}]`),
    );
  if (!Predicate.isObject(node)) return [];
  const here: readonly string[] = [
    ...(node.type === "string" &&
    node.maxLength === undefined &&
    node.enum === undefined &&
    node.const === undefined
      ? [`${path}: string without maxLength`]
      : []),
    ...(node.type === "array" && node.maxItems === undefined
      ? [`${path}: array without maxItems`]
      : []),
  ];
  return [
    ...here,
    ...Object.entries(node).flatMap(([key, value]) =>
      unbounded(value, `${path}.${key}`),
    ),
  ];
};

describe("board schemas hold no unbounded field", () => {
  const schemas = Object.entries(boardEffectSchemas).filter(([, value]) =>
    Schema.isSchema(value),
  );

  it("walks every exported board schema", () => {
    expect(schemas.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        "boardEffectSchema",
        "boardThreadEffectSchema",
        "boardMessageEffectSchema",
        "boardActorEffectSchema",
        "boardPathEffectSchema",
        "boardTaskStateEffectSchema",
        "boardLimitsEffectSchema",
        "boardTaskEffectSchema",
        "boardTaskClaimParametersEffectSchema",
        "boardRequestEffectSchema",
        "boardResultEffectSchema",
        "boardThreadSummaryEffectSchema",
        "boardMessageReplyParametersEffectSchema",
        "boardPathReadResultEffectSchema",
        "boardThreadShowResultEffectSchema",
        "boardThreadRequestEffectSchema",
        "boardThreadResultEffectSchema",
        "boardTaskPlanParametersEffectSchema",
        "boardTaskPlanResultEffectSchema",
        "boardPlanRequestEffectSchema",
      ]),
    );
  });

  it("gives every string a maximum length and every array a maximum count", () => {
    const findings = schemas.flatMap(([name, schema]) =>
      unbounded(inputSchemaFor(schema as Schema.Top), name),
    );
    expect(findings).toEqual([]);
  });

  it("would report a string and an array that carry no bound", () => {
    expect(
      unbounded(
        inputSchemaFor(
          Schema.Struct({
            items: Schema.Array(Schema.String),
            name: Schema.String,
          }),
        ),
        "probe",
      ),
    ).toEqual([
      "probe.properties.items: array without maxItems",
      "probe.properties.items.items: string without maxLength",
      "probe.properties.name: string without maxLength",
    ]);
  });
});
