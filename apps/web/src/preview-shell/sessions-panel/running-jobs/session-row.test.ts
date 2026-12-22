import { describe, expect, it } from "vitest";

import type { SessionRow, SessionStatus } from "../..";

import {
  dotOf,
  isPlainClick,
  lineOf,
  nextRowIndex,
  questionOf,
  rowActionOf,
  statusTextOf,
  tabStopOf,
} from "./session-row";

const session = (patch: Partial<SessionRow> = {}): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id: "a",
  result: "",
  status: "idle",
  statusLine: "Ready for your next message",
  title: "A",
  when: "1m ago",
  ...patch,
});

describe("dotOf", () => {
  it.each<readonly [SessionStatus, string]>([
    ["needs-you", "attention"],
    ["failed", "failed"],
    ["running", "running"],
    ["idle", "open"],
    ["unread", "open"],
    ["done", "done"],
  ])("dots a %s row with %s", (status, dot) => {
    expect(dotOf(status)).toBe(dot);
  });
});

describe("nextRowIndex", () => {
  it.each([
    { current: 0, expected: 1, key: "ArrowDown" },
    { current: 2, expected: 2, key: "ArrowDown" },
    { current: 2, expected: 1, key: "ArrowUp" },
    { current: 0, expected: 0, key: "ArrowUp" },
    { current: 1, expected: 0, key: "Home" },
    { current: 1, expected: 2, key: "End" },
  ])(
    "with 3 rows and row $current focused, $key goes to $expected",
    ({ current, expected, key }) => {
      expect(nextRowIndex(3, current, key)).toBe(expected);
    },
  );

  it("ignores other keys and an empty list", () => {
    expect(nextRowIndex(3, 1, "Enter")).toBeUndefined();
    expect(nextRowIndex(3, 1, "a")).toBeUndefined();
    expect(nextRowIndex(0, 0, "ArrowDown")).toBeUndefined();
  });
});

describe("tabStopOf", () => {
  const ids = ["a", "b", "c"];

  it("prefers the row the focus last left, then the selected row, then the first", () => {
    expect(tabStopOf(ids, "c", "b")).toBe("c");
    expect(tabStopOf(ids, undefined, "b")).toBe("b");
    expect(tabStopOf(ids)).toBe("a");
  });

  it("skips an id that is no longer listed", () => {
    expect(tabStopOf(ids, "gone", "b")).toBe("b");
    expect(tabStopOf(ids, "gone", "also-gone")).toBe("a");
  });

  it("has no stop for no rows", () => {
    expect(tabStopOf([], "a", "a")).toBeUndefined();
  });
});

describe("questionOf and lineOf", () => {
  it("reads the question of a needs-you Session, trimmed, apart from its status line", () => {
    const asking = session({
      question: "  Retry with a longer timeout?  ",
      status: "needs-you",
      statusLine: "Asked you a question",
    });
    expect(questionOf(asking)).toBe("Retry with a longer timeout?");
    expect(lineOf(asking)).toBe("Asked you a question");
  });

  it("falls back to the status line without a usable question", () => {
    const base = {
      status: "needs-you",
      statusLine: "Asked you a question",
    } as const;
    expect(questionOf(session(base))).toBeUndefined();
    expect(questionOf(session({ ...base, question: "   " }))).toBeUndefined();
    expect(lineOf(session(base))).toBe("Asked you a question");
  });

  it("never shows a question on a Session that is not waiting for an answer", () => {
    const failed = session({
      question: "Why?",
      status: "failed",
      statusLine: "Stopped on an error",
    });
    expect(questionOf(failed)).toBeUndefined();
    expect(lineOf(failed)).toBe("Stopped on an error");
  });

  it("shows the result of a done Session, else its status line", () => {
    expect(lineOf(session({ result: "PR #1 open.", status: "done" }))).toBe(
      "PR #1 open.",
    );
    expect(lineOf(session({ status: "done", statusLine: "Done" }))).toBe(
      "Done",
    );
  });

  it.each<readonly [SessionStatus, string]>([
    ["done", "Finished"],
    ["idle", "Ready"],
    ["needs-you", "Asked you a question"],
    ["running", "Working"],
    ["unread", "Ready"],
  ])("says a %s row with no line of its own as %s", (status, words) => {
    expect(lineOf(session({ status, statusLine: "  " }))).toBe(words);
  });

  it("leaves a failed row's line empty when it has no cause, since its pill says Failed", () => {
    expect(lineOf(session({ status: "failed", statusLine: "  " }))).toBe("");
    expect(lineOf(session({ status: "failed", statusLine: "Failed" }))).toBe(
      "",
    );
  });
});

describe("statusTextOf", () => {
  const machine = {
    executors: [],
    id: "m",
    load: 0,
    name: "build-linux-1",
    online: true,
  };

  it("appends the machine to the line when the data names one", () => {
    expect(statusTextOf(session({ machine }))).toBe(
      "Ready for your next message · build-linux-1",
    );
    expect(
      statusTextOf(session({ machine, result: "Merged.", status: "done" })),
    ).toBe("Merged. · build-linux-1");
  });

  it("keeps the line alone without a machine", () => {
    expect(statusTextOf(session())).toBe("Ready for your next message");
  });

  it("says a working Session's running background jobs before the machine", () => {
    const working = session({ machine, status: "running", statusLine: "" });
    expect(statusTextOf(working, 2)).toBe(
      "Working · 2 background jobs · build-linux-1",
    );
    expect(statusTextOf(working, 0)).toBe("Working · build-linux-1");
  });
});

describe("isPlainClick", () => {
  const click = {
    altKey: false,
    button: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  };

  it("opens in place on a plain primary click", () => {
    expect(isPlainClick(click)).toBe(true);
  });

  it("leaves a modified or middle click to the browser", () => {
    expect(isPlainClick({ ...click, metaKey: true })).toBe(false);
    expect(isPlainClick({ ...click, ctrlKey: true })).toBe(false);
    expect(isPlainClick({ ...click, shiftKey: true })).toBe(false);
    expect(isPlainClick({ ...click, altKey: true })).toBe(false);
    expect(isPlainClick({ ...click, button: 1 })).toBe(false);
  });
});

const pressRow = (
  key: string,
  held: Partial<
    Record<"altKey" | "ctrlKey" | "metaKey" | "shiftKey", boolean>
  > = {},
) =>
  rowActionOf({
    altKey: false,
    ctrlKey: false,
    key,
    metaKey: false,
    shiftKey: false,
    ...held,
  });

describe("rowActionOf", () => {
  it("maps R and F2 to rename, P pin, E archive, D done, H snooze and U restore", () => {
    expect(
      ["r", "F2", "P", "e", "d", "h", "u"].map((key) => pressRow(key)),
    ).toEqual([
      "rename",
      "rename",
      "pin",
      "archive",
      "done",
      "snooze",
      "restore",
    ]);
  });

  it("leaves every other key and any modifier to the page", () => {
    expect(pressRow("x")).toBeUndefined();
    expect(pressRow("e", { metaKey: true })).toBeUndefined();
    expect(pressRow("r", { ctrlKey: true })).toBeUndefined();
    expect(pressRow("p", { altKey: true })).toBeUndefined();
    expect(pressRow("E", { shiftKey: true })).toBeUndefined();
  });
});
