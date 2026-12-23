import { describe, expect, it } from "vitest";

import {
  BOARD_SCHEMA_VERSION,
  BOARD_TASK_STATE_OF_LEDGER_STATE,
  boardLimitsSchema,
  boardMessageLimitRefusal,
  boardPathSchema,
  boardTaskStateSchema,
  DEFAULT_BOARD_LIMITS,
  MAX_BOARD_LABELS,
  MAX_BOARD_LINKS,
  MAX_BOARD_MESSAGE_BYTES,
  MAX_BOARD_PATH_LENGTH,
} from "./contract.js";

describe("board model contract", () => {
  it("versions the board schema", () => {
    expect(BOARD_SCHEMA_VERSION).toBe("maia.board/v1");
  });

  it("keeps each default message limit under its ceiling and accepts both", () => {
    expect(DEFAULT_BOARD_LIMITS.labels).toBeLessThan(MAX_BOARD_LABELS);
    expect(DEFAULT_BOARD_LIMITS.links).toBeLessThan(MAX_BOARD_LINKS);
    expect(DEFAULT_BOARD_LIMITS.messageBytes).toBeLessThan(
      MAX_BOARD_MESSAGE_BYTES,
    );
    expect(boardLimitsSchema.parse(DEFAULT_BOARD_LIMITS)).toEqual(
      DEFAULT_BOARD_LIMITS,
    );
    expect(
      boardLimitsSchema.parse({
        labels: MAX_BOARD_LABELS,
        links: MAX_BOARD_LINKS,
        messageBytes: MAX_BOARD_MESSAGE_BYTES,
      }),
    ).toEqual({
      labels: MAX_BOARD_LABELS,
      links: MAX_BOARD_LINKS,
      messageBytes: MAX_BOARD_MESSAGE_BYTES,
    });
    expect(
      boardLimitsSchema.safeParse({
        ...DEFAULT_BOARD_LIMITS,
        links: MAX_BOARD_LINKS + 1,
      }).success,
    ).toBe(false);
  });

  it("names a topic with up to the longest path the board allows", () => {
    expect(boardPathSchema.safeParse("dev").success).toBe(true);
    expect(boardPathSchema.safeParse("security/triage").success).toBe(true);
    expect(boardPathSchema.safeParse("Dev").success).toBe(false);
    expect(
      boardPathSchema.safeParse("a".repeat(MAX_BOARD_PATH_LENGTH + 1)).success,
    ).toBe(false);
  });

  it("reads every Run ledger state as a board task state", () => {
    expect(Object.keys(BOARD_TASK_STATE_OF_LEDGER_STATE).toSorted()).toEqual([
      "active",
      "blocked",
      "ready",
      "stopped",
      "succeeded",
    ]);
    Object.values(BOARD_TASK_STATE_OF_LEDGER_STATE).forEach((state) => {
      expect(boardTaskStateSchema.safeParse(state).success).toBe(true);
    });
  });

  it("refuses a message over a limit and names the limit", () => {
    const limits = { labels: 1, links: 1, messageBytes: 4 };
    const fits = { labels: [{}], links: [{}], text: "four" };
    expect(boardMessageLimitRefusal(fits, limits)).toBeUndefined();
    expect(boardMessageLimitRefusal({ ...fits, text: "five!" }, limits)).toBe(
      "A board message passes its messageBytes limit of 4 (got 5).",
    );
    expect(boardMessageLimitRefusal({ ...fits, links: [{}, {}] }, limits)).toBe(
      "A board message passes its links limit of 1 (got 2).",
    );
    expect(
      boardMessageLimitRefusal({ ...fits, labels: [{}, {}] }, limits),
    ).toBe("A board message passes its labels limit of 1 (got 2).");
  });
});
