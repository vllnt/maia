import { describe, expect, it } from "vitest";

import {
  helperEnvironment,
  PROCESS_HOST_READ_DENIALS_VARIABLE,
} from "./posix-bootstrap.js";

const denials = ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"];

describe("helper environment", () => {
  it("hands a Linux helper its read denials, one path per line, and nothing else", () => {
    expect(PROCESS_HOST_READ_DENIALS_VARIABLE).toBe(
      "MAIA_PROCESS_HOST_DENY_READ",
    );
    (["linux-arm64", "linux-x64"] as const).forEach((targetTriple) => {
      expect(helperEnvironment({ targetTriple }, denials)).toEqual(
        Object.fromEntries([
          [PROCESS_HOST_READ_DENIALS_VARIABLE, denials.join("\n")],
        ]),
      );
    });
  });

  it("keeps every helper's environment empty without denials or off Linux", () => {
    expect(helperEnvironment({ targetTriple: "linux-x64" })).toEqual({});
    expect(helperEnvironment({ targetTriple: "linux-x64" }, [])).toEqual({});
    expect(
      helperEnvironment({ targetTriple: "darwin-arm64" }, denials),
    ).toEqual({});
  });
});
