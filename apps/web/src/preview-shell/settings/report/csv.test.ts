import { describe, expect, it } from "vitest";

import { csvText } from "./csv";

describe("csvText", () => {
  it("joins cells with commas and rows with line breaks", () => {
    expect(
      csvText([
        ["Time", "Actor"],
        ["3m ago", "Sam Okafor"],
      ]),
    ).toBe("Time,Actor\n3m ago,Sam Okafor");
  });

  it("quotes a cell with a comma, a quote or a line break", () => {
    expect(csvText([["a,b", 'say "hi"', "one\ntwo"]])).toBe(
      '"a,b","say ""hi""","one\ntwo"',
    );
  });

  it("defuses a cell that a spreadsheet would run as a formula", () => {
    expect(csvText([["=SUM(A1)", "+1", "@name", "-2"]])).toBe(
      "'=SUM(A1),'+1,'@name,'-2",
    );
  });

  it("is empty for no rows", () => {
    expect(csvText([])).toBe("");
  });
});
