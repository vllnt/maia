import { describe, expect, it } from "vitest";

import { sha256 } from "./layout.js";
import {
  checksumLines,
  packageDigest,
  releaseVersionOf,
  runtimeIdFor,
} from "./release-id.js";

describe("checksumLines", () => {
  it("sorts the lines by path and ends each with a newline", () => {
    expect(
      checksumLines([
        { path: "b.js", sha256: "22" },
        { path: "a.js", sha256: "11" },
      ]),
    ).toBe("11  a.js\n22  b.js\n");
  });

  it("is empty for no files", () => {
    expect(checksumLines([])).toBe("");
  });
});

describe("packageDigest", () => {
  it("hashes the checksum lines of the files", () => {
    const files = [{ bytes: 1, path: "a.js", sha256: "11" }];
    expect(packageDigest(files)).toBe(sha256(checksumLines(files)));
  });
});

describe("releaseVersionOf", () => {
  it("drops the twelve hex digits of the release id", () => {
    expect(releaseVersionOf("1.2.3-canary.4-0123456789ab")).toBe(
      "1.2.3-canary.4",
    );
  });

  it("keeps an id that has no such suffix", () => {
    expect(releaseVersionOf("1.2.3")).toBe("1.2.3");
  });
});

describe("runtimeIdFor", () => {
  it("names the runtime after the first twelve digits of its hash", () => {
    expect(
      runtimeIdFor({ bytes: 1, path: "node", sha256: "0123456789abcdef" }),
    ).toBe("node-0123456789ab");
  });
});
