import { describe, expect, it } from "vitest";

import { suiteMode } from "./linux-native-host.js";

const UNRUNNABLE = "the tests run as root";

describe("What a Linux process host suite does on a host", () => {
  it("fails, whatever the kernel, when the run requires the host and the host cannot run the helper", () => {
    expect(suiteMode(UNRUNNABLE, true, true)).toBe("fail");
    expect(suiteMode(UNRUNNABLE, true, false)).toBe("fail");
  });

  it("skips when nothing requires the host and the host cannot run the helper", () => {
    expect(suiteMode(UNRUNNABLE, false, true)).toBe("skip");
    expect(suiteMode(UNRUNNABLE, false, false)).toBe("skip");
  });

  it("runs the suites that fit the kernel and skips the others where the helper runs", () => {
    expect(suiteMode(undefined, false, true)).toBe("run");
    expect(suiteMode(undefined, false, false)).toBe("skip");
    expect(suiteMode(undefined, true, true)).toBe("run");
    expect(suiteMode(undefined, true, false)).toBe("skip");
  });
});
