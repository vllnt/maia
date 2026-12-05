import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { matchExpressionOf } from "./query.js";

describe("Session search match expression", () => {
  it("quotes every word and matches the last one as a prefix", () => {
    expect(matchExpressionOf("deploy")).toBe('"deploy"*');
    expect(matchExpressionOf("deploy the node")).toBe('"deploy" "the" "node"*');
  });

  it("treats an operator, a column filter and a wildcard as plain words", () => {
    expect(matchExpressionOf("fish OR chips")).toBe('"fish" "OR" "chips"*');
    expect(matchExpressionOf("NEAR(a b) title:x ^y -z")).toBe(
      '"NEAR(a" "b)" "title:x" "^y" "-z"*',
    );
    expect(matchExpressionOf("deploy*")).toBe('"deploy*"*');
  });

  it("doubles a quote, so a word cannot close its own string", () => {
    expect(matchExpressionOf('say "hi')).toBe('"say" """hi"*');
    expect(matchExpressionOf('a"b" OR "c')).toBe('"a""b""" "OR" """c"*');
  });

  it("drops a word with no letter or digit, and answers none when nothing is left", () => {
    expect(matchExpressionOf("!!! ??? deploy")).toBe('"deploy"*');
    expect(matchExpressionOf('" * ( ) -')).toBeUndefined();
    expect(matchExpressionOf("")).toBeUndefined();
  });

  it("keeps at most eight distinct words, the last typed one last as the prefix", () => {
    const words = Array.from({ length: 20 }, (_, index) => `w${String(index)}`);
    expect(matchExpressionOf([...words, "w0", "w1"].join(" "))).toBe(
      '"w0" "w2" "w3" "w4" "w5" "w6" "w7" "w1"*',
    );
    expect(matchExpressionOf("a b c d e f g h i")).toBe(
      '"a" "b" "c" "d" "e" "f" "g" "i"*',
    );
    expect(matchExpressionOf("a a b")).toBe('"a" "b"*');
  });

  it("keeps words of any script", () => {
    expect(matchExpressionOf("日本語 テスト")).toBe('"日本語" "テスト"*');
  });

  it("is never a syntax error for SQLite's own parser, whatever the input", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(
      "CREATE VIRTUAL TABLE t USING fts5(body, tokenize = 'unicode61 remove_diacritics 2')",
    );
    database.exec("INSERT INTO t(body) VALUES ('fish or chips near the sea')");
    const hostile = [
      '"',
      '""',
      '"""',
      "'",
      "\\",
      "(",
      ")",
      "NEAR(",
      "NEAR(a b, 1)",
      "a OR",
      "OR a",
      "NOT",
      "AND",
      "body:fish",
      "{body}: fish",
      "^fish",
      "fish*",
      "*fish",
      "-fish",
      "+fish",
      "fish AND NOT chips",
      "fish OR chips",
      "a:b:c",
      "x'; DROP TABLE t; --",
      "\u{1F600} fish",
      "café",
    ];
    hostile.forEach((query) => {
      const expression = matchExpressionOf(query);
      if (expression === undefined) return;
      expect(() =>
        database.prepare("SELECT rowid FROM t WHERE t MATCH ?").all(expression),
      ).not.toThrow();
    });
    expect(
      database
        .prepare("SELECT count(*) AS n FROM t WHERE t MATCH ?")
        .get(matchExpressionOf("fish OR chips") ?? ""),
    ).toEqual({ n: 1 });
    expect(
      database
        .prepare("SELECT count(*) AS n FROM t WHERE t MATCH ?")
        .get(matchExpressionOf("fish NOT chips") ?? ""),
    ).toEqual({ n: 0 });
    database.close();
  });
});
