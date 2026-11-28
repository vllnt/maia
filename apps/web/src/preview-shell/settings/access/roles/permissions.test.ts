import { describe, expect, it } from "vitest";

import { PERMISSION_GROUPS, PERMISSIONS } from "./permissions";

describe("the permissions", () => {
  it("have one id each, a label, and a place in a group", () => {
    const ids = PERMISSIONS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(PERMISSIONS.every(({ label }) => label.trim() !== "")).toBe(true);
    expect(
      PERMISSION_GROUPS.every(({ permissions }) => permissions.length > 0),
    ).toBe(true);
  });

  it("are all held by the owner", () => {
    expect(PERMISSIONS.filter(({ roles }) => !roles.includes("owner"))).toEqual(
      [],
    );
  });

  it("cover Agents and who may confirm", () => {
    const titles = PERMISSION_GROUPS.map(({ title }) => title);
    expect(titles).toContain("Agents");
    expect(titles).toContain("Who may confirm");
  });

  it("give the guest nothing by default, since a guest works in what is shared with them", () => {
    expect(PERMISSIONS.filter(({ roles }) => roles.includes("guest"))).toEqual(
      [],
    );
  });
});
