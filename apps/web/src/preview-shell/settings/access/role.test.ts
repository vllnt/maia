import { describe, expect, it } from "vitest";

import { INVITE_ROLES, ROLE_LABEL, ROLE_SENTENCE, roleOf, ROLES } from "./role";

describe("the roles", () => {
  it("run from the most access to the least, each with a label and a sentence", () => {
    expect(ROLES).toEqual(["owner", "admin", "member", "viewer", "guest"]);
    expect(ROLES.map((role) => ROLE_LABEL[role])).toEqual([
      "Owner",
      "Admin",
      "Member",
      "Viewer",
      "Guest",
    ]);
    expect(ROLES.filter((role) => ROLE_SENTENCE[role].length < 20)).toEqual([]);
  });

  it("leave owner out of what an invite may give", () => {
    expect(INVITE_ROLES).toEqual(["admin", "member", "viewer", "guest"]);
  });

  it("read a form value as a role, and nothing else", () => {
    expect(roleOf("admin")).toBe("admin");
    expect(roleOf("Admin")).toBeUndefined();
    expect(roleOf("")).toBeUndefined();
  });
});
