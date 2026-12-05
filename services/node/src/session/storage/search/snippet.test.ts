import {
  MAX_SESSION_SEARCH_SNIPPET_LENGTH,
  MAX_SESSION_SEARCH_SNIPPET_RANGES,
} from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { MATCH_END, MATCH_START, snippetOf } from "./snippet.js";

const mark = (text: string) => `${MATCH_START}${text}${MATCH_END}`;

describe("Session search snippet", () => {
  it("turns marked matches into offset ranges over the plain text", () => {
    const snippet = snippetOf(`run the ${mark("deploy")} and ${mark("test")}`);
    expect(snippet.text).toBe("run the deploy and test");
    expect(snippet.ranges).toEqual([
      { end: 14, start: 8 },
      { end: 23, start: 19 },
    ]);
    snippet.ranges.forEach(({ end, start }) => {
      expect(["deploy", "test"]).toContain(snippet.text.slice(start, end));
    });
  });

  it("reads a line break or a run of spaces as one space, and trims the ends", () => {
    const snippet = snippetOf(`  first line\n\n   ${mark("second")}\t line  `);
    expect(snippet.text).toBe("first line second line");
    expect(snippet.ranges).toEqual([{ end: 17, start: 11 }]);
  });

  it("counts offsets in UTF-16 code units, as `String.slice` does", () => {
    const snippet = snippetOf(`\u{1F600} ${mark("x")}`);
    expect(snippet.text).toBe("\u{1F600} x");
    expect(snippet.ranges).toEqual([{ end: 4, start: 3 }]);
  });

  it("keeps an ellipsis that opens or closes the cut", () => {
    const snippet = snippetOf(`… and ${mark("then")} …`);
    expect(snippet.text).toBe("… and then …");
    expect(snippet.ranges).toEqual([{ end: 10, start: 6 }]);
  });

  it("cuts a long text to the bound at a code point and drops a range that falls outside it", () => {
    const long = `${mark("early")} ${"w ".repeat(400)}${mark("late")}`;
    const snippet = snippetOf(long);
    expect(snippet.text.length).toBeLessThanOrEqual(
      MAX_SESSION_SEARCH_SNIPPET_LENGTH,
    );
    expect(snippet.text.endsWith("…")).toBe(true);
    expect(snippet.ranges).toEqual([{ end: 5, start: 0 }]);
    const emoji = snippetOf("\u{1F600}".repeat(200));
    expect(emoji.text.length).toBeLessThanOrEqual(
      MAX_SESSION_SEARCH_SNIPPET_LENGTH,
    );
    expect(emoji.text.slice(0, -1)).not.toMatch(/[\uD800-\uDBFF]$/u);
  });

  it("clamps a range that runs past the cut", () => {
    const snippet = snippetOf(
      `${"a ".repeat(110)}${mark("long long long long long")}`,
    );
    snippet.ranges.forEach(({ end, start }) => {
      expect(start).toBeLessThan(end);
      expect(end).toBeLessThanOrEqual(snippet.text.length);
    });
  });

  it("reports at most 16 ranges", () => {
    const snippet = snippetOf(
      Array.from({ length: 30 }, () => mark("a")).join(" "),
    );
    expect(snippet.ranges).toHaveLength(MAX_SESSION_SEARCH_SNIPPET_RANGES);
  });

  it("ignores a marker with no partner and closes a match left open at the end", () => {
    expect(snippetOf(`a ${MATCH_END}b ${MATCH_START}c`)).toEqual({
      ranges: [{ end: 5, start: 4 }],
      text: "a b c",
    });
    expect(snippetOf(`${mark("")}x`)).toEqual({ ranges: [], text: "x" });
  });

  it("never answers an empty text", () => {
    expect(snippetOf("")).toEqual({ ranges: [], text: "…" });
    expect(snippetOf(" \n ")).toEqual({ ranges: [], text: "…" });
  });
});
