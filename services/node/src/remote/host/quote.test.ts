import { describe, expect, it } from "vitest";

import { PROFILE_PATTERN, SSH_HOST_PATTERN } from "./quote.js";

describe("remote target patterns", () => {
  it("never lets a host or profile become an option or a path", () => {
    expect(SSH_HOST_PATTERN.test("vps-master")).toBe(true);
    expect(SSH_HOST_PATTERN.test("ubuntu@192.0.2.10")).toBe(true);
    expect(SSH_HOST_PATTERN.test("-oProxyCommand=sh")).toBe(false);
    expect(SSH_HOST_PATTERN.test("host;id")).toBe(false);
    expect(PROFILE_PATTERN.test("dev-s10")).toBe(true);
    expect(PROFILE_PATTERN.test("../x")).toBe(false);
  });
});
