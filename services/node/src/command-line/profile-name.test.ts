import { LOCAL_NODE_MAX_PROFILE_LENGTH } from "@maiaos/protocol/node-profile";
import { describe, expect, it } from "vitest";

import { INVALID_PROFILE_MESSAGE, isProfileName } from "./profile-name.js";

describe("profile names", () => {
  ["default", "work-1", "a.b_c", "A"].forEach((name) => {
    it(`accepts ${name}`, () => {
      expect(isProfileName(name)).toBe(true);
    });
  });

  [
    "",
    "-lead",
    ".hidden",
    "has space",
    "slash/name",
    "a".repeat(LOCAL_NODE_MAX_PROFILE_LENGTH + 1),
  ].forEach((name) => {
    it(`refuses ${JSON.stringify(name.slice(0, 12))}`, () => {
      expect(isProfileName(name)).toBe(false);
    });
  });

  it("states the rule with the length limit", () => {
    expect(INVALID_PROFILE_MESSAGE).toContain(
      String(LOCAL_NODE_MAX_PROFILE_LENGTH),
    );
  });
});
