import { describe, expect, it } from "vitest";

import { channelOf } from "./channel";

describe("the release channel a page shows", () => {
  it("is the shell's own channel in a shell window, whatever the Node's profile", () => {
    expect(channelOf("nightly", "default")).toBe("nightly");
    expect(channelOf("dev", "nightly")).toBe("dev");
    expect(channelOf("stable", "nightly")).toBe("stable");
  });

  it("follows the Node's profile in a browser for the Nightly and Dev apps' profiles", () => {
    expect(channelOf(undefined, "nightly")).toBe("nightly");
    expect(channelOf(undefined, "dev")).toBe("dev");
  });

  it.each(["default", "work", "Nightly", "nightly-2", undefined])(
    "is Stable in a browser for the profile %s",
    (profile) => {
      expect(channelOf(undefined, profile)).toBe("stable");
    },
  );
});
