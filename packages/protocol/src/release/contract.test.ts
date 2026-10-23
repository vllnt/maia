import { describe, expect, it } from "vitest";

import { releaseChannelSchema } from "./contract.js";
import {
  channelOf,
  installableChannelOf,
  parseVersion,
  RELEASE_CHANNELS,
} from "./version.js";

const D132 = /D-132/u;

describe("release version parsing", () => {
  it("parses release and pre-release versions", () => {
    expect(parseVersion("0.4.0-nightly.20261001.2")).toEqual({
      major: 0,
      minor: 4,
      patch: 0,
      prerelease: ["nightly", "20261001", "2"],
    });
    expect(parseVersion(" 1.2.3 \n").prerelease).toEqual([]);
  });

  it.each(["1.2", "01.2.3", "1.2.3-rc.01", "v1.2.3", "", "1.2.3-"])(
    "refuses the invalid version %j",
    (text) => {
      expect(() => parseVersion(text)).toThrow(TypeError);
    },
  );
});

describe("release channel of a version", () => {
  it.each([
    ["0.4.0", "stable"],
    ["0.4.0-rc.1", "next"],
    ["0.4.0-nightly.20261001.1", "nightly"],
    ["0.4.0-canary.7", "canary"],
  ] as const)("reads %s as %s", (version, channel) => {
    expect(channelOf(version)).toBe(channel);
  });

  it("refuses a pre-release that belongs to no channel", () => {
    expect(() => channelOf("0.4.0-beta.1")).toThrow(/no release channel/u);
  });
});

describe("installable channel (D-132)", () => {
  it.each([
    ["0.1.0-canary.3", "canary"],
    ["0.1.0-canary.1", "canary"],
    ["0.3.1-canary.40", "canary"],
    ["0.1.0-nightly.20261022.12", "nightly"],
    ["1.4.2-nightly.20261022.1", "nightly"],
  ] as const)("accepts %s as %s", (version, channel) => {
    expect(installableChannelOf(version)).toBe(channel);
  });

  it.each(["0.1.0", "1.0.0", "0.1.0-rc.1", "0.1.0-rc.2"])(
    "blocks the stable and next version %s with the D-132 message",
    (version) => {
      expect(() => installableChannelOf(version)).toThrow(D132);
      expect(() => installableChannelOf(version)).toThrow(TypeError);
    },
  );

  it.each([
    "0.1.0-beta.1",
    "0.1.0-canary",
    "0.1.0-canary.0",
    "0.1.0-canary.3.1",
    "0.1.0-canary.44938d4.manual.1",
    "0.1.0-canary.d14f592.33.1",
    "0.1.0-canary.9007199254740993",
    "0.1.0-nightly",
    "0.1.0-nightly.20261022",
    "0.1.0-nightly.2026102.1",
    "0.1.0-nightly.202610221.1",
    "0.1.0-nightly.20261022.0",
    "0.1.0-nightly.20261022.1.1",
    "0.1.0-nightly.2026-10-22.1",
    " 0.1.0-canary.3",
    "0.1.0-canary.3\n",
    "9007199254740993.0.0-canary.1",
    "not a version",
  ])("refuses the other shape %j", (version) => {
    expect(() => installableChannelOf(version)).toThrow(TypeError);
  });
});

describe("release channel schema", () => {
  it.each(RELEASE_CHANNELS)("accepts the channel %s", (channel) => {
    expect(releaseChannelSchema.parse(channel)).toBe(channel);
  });

  it.each(["beta", "Stable", "", " canary", undefined, 1, {}, ["canary"]])(
    "rejects %j",
    (value) => {
      expect(releaseChannelSchema.safeParse(value).success).toBe(false);
    },
  );
});
