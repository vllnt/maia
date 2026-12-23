import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { FAKE_PNPM_VERSION, fakeAssets, NIGHTLY_1 } from "./assets.js";

const textOf = (bytes: Uint8Array | undefined): string =>
  Buffer.from(bytes ?? []).toString("utf8");

describe("fakeAssets", () => {
  it("holds a tarball per package, the install project and the sums", () => {
    const names = [...fakeAssets(NIGHTLY_1).keys()];
    expect(names).toHaveLength(8);
    expect(names).toContain(`maiaos-node-${NIGHTLY_1}.tgz`);
    expect(names).toContain("maia-install.json");
    expect(names.at(-1)).toBe("SHA256SUMS");
  });

  it("lists the digest of every other file in SHA256SUMS", () => {
    const files = fakeAssets(NIGHTLY_1);
    const expected = [...files]
      .filter(([name]) => name !== "SHA256SUMS")
      .map(
        ([name, bytes]) =>
          `${createHash("sha256").update(bytes).digest("hex")}  ${name}\n`,
      )
      .join("");
    expect(textOf(files.get("SHA256SUMS"))).toBe(expected);
  });

  it("names the pnpm version and pins it in packageManager unless told not to", () => {
    const pinned = textOf(fakeAssets(NIGHTLY_1).get("maia-install.json"));
    expect(pinned).toContain(`"pnpm":"${FAKE_PNPM_VERSION}"`);
    expect(pinned).toContain("packageManager");

    const unpinned = textOf(
      fakeAssets(NIGHTLY_1, { pinned: false, pnpm: "10.0.0" }).get(
        "maia-install.json",
      ),
    );
    expect(unpinned).toContain(`"pnpm":"10.0.0"`);
    expect(unpinned).not.toContain("packageManager");
  });
});
