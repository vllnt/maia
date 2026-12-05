import { describe, expect, it } from "vitest";

import { channelOf } from "./channel";

describe("the release channel a page shows", () => {
  it("is the shell's own channel in a shell window, whatever the Node runs", () => {
    expect(channelOf("nightly", "1.0.0")).toBe("nightly");
    expect(channelOf("dev", "0.1.0-canary.90")).toBe("dev");
    expect(channelOf("stable", "0.1.0-canary.90")).toBe("stable");
  });

  it("is Nightly in a browser when the Node runs a canary or nightly release", () => {
    expect(channelOf(undefined, "0.1.0-canary.93")).toBe("nightly");
    expect(channelOf(undefined, "0.1.0-nightly.20261205.1")).toBe("nightly");
  });

  it.each([
    "1.2.3",
    "0.0.0",
    "0.1.0-rc.1",
    "canary",
    "0.1.0-canary",
    undefined,
  ])("is Stable in a browser for the version %s", (version) => {
    expect(channelOf(undefined, version)).toBe("stable");
  });
});
