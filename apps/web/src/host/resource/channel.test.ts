import { describe, expect, it } from "vitest";

import { createProfileName } from "../../../../../scripts/dev/isolation.mjs";

import { channelOf, checkoutLabel } from "./channel";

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

  it("is Dev in a browser for a dev worktree's profile", () => {
    expect(channelOf(undefined, "dev-fix-login-0a1b2c")).toBe("dev");
    expect(channelOf(undefined, "dev-a-ffffff")).toBe("dev");
    expect(channelOf(undefined, createProfileName("fix-login"))).toBe("dev");
  });

  it.each([
    "default",
    "work",
    "Nightly",
    "nightly-2",
    "dev-x",
    "dev-x-0A1B2C",
    undefined,
  ])("is Stable in a browser for the profile %s", (profile) => {
    expect(channelOf(undefined, profile)).toBe("stable");
  });
});

describe("the checkout a dev build shows", () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";

  it("names the branch and the short commit", () => {
    expect(checkoutLabel({ branch: "wt/fix-login", commit })).toBe(
      "wt/fix-login@0123456",
    );
  });

  it("names the short commit alone on a detached HEAD, and nothing without a checkout", () => {
    expect(checkoutLabel({ commit })).toBe("0123456");
    expect(checkoutLabel()).toBeUndefined();
  });
});
