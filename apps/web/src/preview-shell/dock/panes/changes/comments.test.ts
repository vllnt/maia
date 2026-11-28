import { describe, expect, it } from "vitest";

import {
  commentsMessageOf,
  type DiffComment,
  lineLabelOf,
  MAX_MESSAGE_BYTES,
  withComment,
} from "./comments";
import { numberedLinesOf } from "./diff";

const HUNK = {
  header: "@@ -10,4 +10,4 @@",
  lines: [" keep();", "-old();", "+fresh();", " tail();"],
};
const LINES = numberedLinesOf(HUNK);

const comment = ({
  body,
  from,
  id,
  path,
  to,
}: {
  readonly body: string;
  readonly from: number;
  readonly id: string;
  readonly path: string;
  readonly to: number;
}): DiffComment => ({ body, id, lines: LINES.slice(from, to + 1), path });

describe("lineLabelOf", () => {
  it("names one line, a range, and the old side of removed lines", () => {
    expect(lineLabelOf(LINES.slice(0, 1))).toBe("line 10");
    expect(lineLabelOf(LINES.slice(1, 2))).toBe("old line 11");
    expect(lineLabelOf(LINES.slice(2, 4))).toBe("lines 11–12");
    expect(lineLabelOf(LINES.slice(1, 3))).toBe("old line 11 to line 11");
    expect(lineLabelOf([])).toBe("");
  });
});

describe("commentsMessageOf", () => {
  it("maps every comment to one numbered item with its file, lines and quoted code", () => {
    const message = commentsMessageOf([
      comment({
        body: "Name it after what it does.",
        from: 2,
        id: "c1",
        path: "src/app.ts",
        to: 2,
      }),
      comment({
        body: "  Split this block.  ",
        from: 0,
        id: "c2",
        path: "src/app.ts",
        to: 3,
      }),
    ]);
    expect(message).toEqual({
      status: "ready",
      text: [
        "Review comments on your changes (2). Address each one, then reply with what you changed.",
        [
          "1. `src/app.ts` line 11",
          "```diff",
          "+fresh();",
          "```",
          "Name it after what it does.",
        ].join("\n"),
        [
          "2. `src/app.ts` lines 10–12",
          "```diff",
          " keep();",
          "-old();",
          "+fresh();",
          " tail();",
          "```",
          "Split this block.",
        ].join("\n"),
      ].join("\n\n"),
    });
  });

  it("leaves out comments with no words, and sends nothing when none is left", () => {
    expect(commentsMessageOf([])).toEqual({ status: "empty" });
    expect(
      commentsMessageOf([
        comment({ body: "   ", from: 0, id: "c1", path: "a.ts", to: 0 }),
      ]),
    ).toEqual({
      status: "empty",
    });
  });

  it("quotes the first eight lines of a long range and counts the rest", () => {
    const long = numberedLinesOf({
      header: "@@ -1,0 +1,12 @@",
      lines: Array.from({ length: 12 }, (_, index) => `+line ${String(index)}`),
    });
    const message = commentsMessageOf([
      { body: "Too long.", id: "c1", lines: long, path: "a.ts" },
    ]);
    expect(message.status).toBe("ready");
    if (message.status !== "ready") return;
    expect(message.text).toContain("+line 7\n… 4 more lines\n```");
    expect(message.text).not.toContain("+line 8");
  });

  it("refuses a message over the Node's 16 KiB turn limit before any request", () => {
    const body = "x".repeat(MAX_MESSAGE_BYTES);
    expect(
      commentsMessageOf([
        comment({ body: body, from: 0, id: "c1", path: "a.ts", to: 0 }),
      ]),
    ).toMatchObject({ status: "too-long" });
  });
});

describe("withComment", () => {
  it("keeps comments in file order, then line order", () => {
    const order = ["b.ts", "a.ts"];
    const sorted = [
      comment({ body: "x", from: 3, id: "late", path: "a.ts", to: 3 }),
      comment({ body: "x", from: 0, id: "first", path: "b.ts", to: 0 }),
      comment({ body: "x", from: 0, id: "early", path: "a.ts", to: 0 }),
    ].reduce<readonly DiffComment[]>(
      (all, item) => withComment(all, item, order),
      [],
    );
    expect(sorted.map(({ id }) => id)).toEqual(["first", "early", "late"]);
  });
});
