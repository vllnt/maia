import { describe, expect, it } from "vitest";

import { cursorFields, cursorSequence } from "./messages.js";

const absent: readonly (string | undefined)[] = [undefined];
const sequenceOf = (row: { readonly sequence: number }) => row.sequence;

describe("cursorSequence", () => {
  it("starts at zero without a cursor and reads a decimal sequence", () => {
    expect(cursorSequence(absent[0])).toBe(0);
    expect(cursorSequence("0")).toBe(0);
    expect(cursorSequence("1234")).toBe(1234);
  });

  it.each(["", "01", "-1", "1.5", "12345678901234567", "next"])(
    "refuses the cursor %j as not issued by this Node",
    (cursor) => {
      expect(() => cursorSequence(cursor)).toThrow(
        "The board cursor is not one this Node issued.",
      );
    },
  );
});

describe("cursorFields", () => {
  const rows = [{ sequence: 1 }, { sequence: 2 }, { sequence: 3 }];

  it("names the last row of the page when one more row follows", () => {
    expect(cursorFields(rows, 2, sequenceOf)).toEqual({ nextCursor: "2" });
  });

  it("names no cursor on the last page", () => {
    expect(cursorFields(rows, 3, sequenceOf)).toEqual({});
    expect(cursorFields([], 3, sequenceOf)).toEqual({});
  });
});
