import { MIN_REFERENCE_PREFIX_LENGTH } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { ancestorKeys, distinct, idPrefix } from "./resolution.js";
import { decodeRows } from "./rows.js";

const digits = "a".repeat(MIN_REFERENCE_PREFIX_LENGTH);

describe("idPrefix", () => {
  it("accepts bare digits and the kind-tagged form alike", () => {
    expect(idPrefix("session", digits)).toBe(`session_${digits}`);
    expect(idPrefix("session", `session_${digits}`)).toBe(`session_${digits}`);
  });

  it("refuses a prefix that is too short or not hexadecimal", () => {
    expect(idPrefix("session", digits.slice(1))).toBeUndefined();
    expect(idPrefix("session", `${digits}z`)).toBeUndefined();
  });
});

describe("distinct", () => {
  it("keeps the first row of each ID", () => {
    const rows = decodeRows(
      JSON.parse(
        '[{"id":"session_a","label":"first","projectId":null},{"id":"session_a","label":"again","projectId":null},{"id":"session_b","label":null,"projectId":"project_1"}]',
      ),
    );
    expect(distinct(rows)).toEqual([rows[0], rows[2]]);
  });
});

describe("ancestorKeys", () => {
  it("lists the path, each parent and the root", () => {
    const keys = ancestorKeys("/work/repo/src");
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(4);
  });
});
