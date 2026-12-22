import { describe, expect, it } from "vitest";

import { SECTION_GROUPS } from "../catalog";

import { filterSectionGroups } from "./filter";

const idsOf = (query: string) =>
  filterSectionGroups(SECTION_GROUPS, query).flatMap(({ sections }) =>
    sections.map(({ id }) => id),
  );

describe("the Settings sidebar's filter", () => {
  it("keeps every group for an empty or blank filter", () => {
    expect(filterSectionGroups(SECTION_GROUPS, "")).toBe(SECTION_GROUPS);
    expect(filterSectionGroups(SECTION_GROUPS, "   ")).toBe(SECTION_GROUPS);
  });

  it("matches titles whatever the case", () => {
    expect(idsOf("MACHINES")).toContain("machines");
    expect(idsOf("keyboard")).toEqual(["shortcuts"]);
  });

  it("matches descriptions too, and drops groups with no match", () => {
    const groups = filterSectionGroups(SECTION_GROUPS, "passkeys");
    expect(
      groups.flatMap(({ sections }) => sections.map(({ id }) => id)),
    ).toContain("account");
    expect(groups.every(({ sections }) => sections.length > 0)).toBe(true);
  });

  it("ignores accents and finds nothing for a word no section has", () => {
    expect(idsOf("Thème")).toContain("appearance");
    expect(idsOf("zzzz-no-such")).toEqual([]);
  });
});
