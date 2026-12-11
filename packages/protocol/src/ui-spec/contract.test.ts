import { describe, expect, it } from "vitest";

import { UI_SPEC_CATALOG } from "./catalog.js";
import { uiSpecSchema } from "./contract.js";

const lane = (name: string) => ({
  actions: ["board.task.update", "board.task.cancel"],
  children: [],
  props: { lane: name },
  type: "TaskLane",
});
const board = {
  catalog: UI_SPEC_CATALOG.version,
  elements: {
    backlog: lane("backlog"),
    board: {
      actions: ["board.task.create"],
      children: ["triage", "backlog"],
      props: {},
      query: "board.task.list",
      type: "TaskBoard",
    },
    triage: lane("triage"),
  },
  root: "board",
  slot: "page.section",
};
const withElement = (name: string, value: unknown) => ({
  ...board,
  elements: { ...board.elements, [name]: value },
});
const messageOf = (input: unknown): string => {
  const result = uiSpecSchema.safeParse(input);
  expect(result.success).toBe(false);
  return result.success ? "" : String(result.error);
};

describe("UI spec", () => {
  it("decodes the Tasks board spec unchanged", () => {
    expect(uiSpecSchema.parse(board)).toEqual(board);
  });

  it("refuses an unknown component, an approval-like one and raw HTML", () => {
    expect(
      messageOf(withElement("triage", { ...lane("triage"), type: "Html" })),
    ).toMatch(/TaskLane/u);
    expect(
      uiSpecSchema.safeParse(
        withElement("triage", {
          actions: [],
          children: [],
          props: { label: "Approve" },
          type: "ApprovalCard",
        }),
      ).success,
    ).toBe(false);
    expect(
      uiSpecSchema.safeParse(
        withElement("board", {
          ...board.elements.board,
          props: { html: "<b>x</b>" },
        }),
      ).success,
    ).toBe(false);
  });

  it("refuses an unknown slot and an unknown catalog version", () => {
    expect(messageOf({ ...board, slot: "chrome.header" })).toMatch(
      /page\.section/u,
    );
    expect(
      uiSpecSchema.safeParse({ ...board, catalog: "maia.ui-spec.catalog/v0" })
        .success,
    ).toBe(false);
  });

  it("binds queries to read operations and actions to the component's list", () => {
    expect(
      uiSpecSchema.safeParse(
        withElement("board", {
          ...board.elements.board,
          query: "board.task.create",
        }),
      ).success,
    ).toBe(false);
    expect(
      uiSpecSchema.safeParse(
        withElement("triage", { ...lane("triage"), query: "board.task.list" }),
      ).success,
    ).toBe(false);
    expect(
      uiSpecSchema.safeParse(
        withElement("triage", {
          ...lane("triage"),
          actions: ["session.delete"],
        }),
      ).success,
    ).toBe(false);
    expect(
      messageOf(
        withElement("triage", {
          ...lane("triage"),
          actions: ["board.task.cancel", "board.task.cancel"],
        }),
      ),
    ).toMatch(/action twice/u);
  });

  it("refuses a spec deeper than the bound", () => {
    const depth = UI_SPEC_CATALOG.limits.maxDepth + 1;
    const elements = Object.fromEntries(
      Array.from({ length: depth }, (_, index) => [
        `level_${String(index)}`,
        {
          ...board.elements.board,
          children: index + 1 < depth ? [`level_${String(index + 1)}`] : [],
        },
      ]),
    );
    expect(messageOf({ ...board, elements, root: "level_0" })).toMatch(
      /nests at most 8 levels/u,
    );
  });

  it("refuses graph and rule breaks with the element they name", () => {
    expect(
      messageOf({
        ...board,
        elements: { ...board.elements, extra: lane("done") },
      }),
    ).toMatch(/"extra" is not reachable/u);
    expect(
      messageOf(
        withElement("board", {
          ...board.elements.board,
          children: ["triage", "missing"],
        }),
      ),
    ).toMatch(/"missing" is named but not defined/u);
    expect(
      messageOf(
        withElement("board", {
          ...board.elements.board,
          children: ["triage", "triage"],
        }),
      ),
    ).toMatch(/"triage" is used twice/u);
    expect(messageOf(withElement("backlog", lane("triage")))).toMatch(
      /shows a lane twice/u,
    );
    expect(
      messageOf({
        ...board,
        elements: {
          inner: { ...board.elements.board, children: [] },
          outer: { ...board.elements.board, children: ["inner"] },
        },
        root: "outer",
      }),
    ).toMatch(/cannot hold a TaskBoard/u);
    expect(messageOf(withElement("Bad Key", lane("done")))).toMatch(
      /Element key "Bad Key"/u,
    );
  });

  it("refuses a spec over the element bound", () => {
    const { maxElements } = UI_SPEC_CATALOG.limits;
    const many = Object.fromEntries(
      Array.from({ length: maxElements }, (_, index) => [
        `lane_${String(index)}`,
        lane("done"),
      ]),
    );
    expect(
      messageOf({ ...board, elements: { ...board.elements, ...many } }),
    ).toMatch(/at most 64 elements/u);
  });
});
