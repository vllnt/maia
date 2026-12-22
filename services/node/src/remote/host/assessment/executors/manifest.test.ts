import { describe, expect, it } from "vitest";

import { readInstallManifest, writeInstallManifest } from "./manifest.js";

/**
 * Manifests as earlier Maia builds wrote them, frozen as literal text so a
 * change to today's writer or reader cannot move them. The first form is
 * the one `84bd0e25` wrote for a local build.
 */
const FROZEN = {
  firstInstall:
    '{"active":"0.0.0-0123456789ab","createdRoot":true,"profile":"dev-s10","releases":[{"id":"0.0.0-0123456789ab","runtime":"node-0123456789ab"}],"schema":"maia.remote-install/v1","unit":"maia-node-dev-s10.service"}',
  keptState:
    '{"createdRoot":false,"profile":"default","releases":[],"schema":"maia.remote-install/v1","unit":"maia-node-default.service"}',
  upgraded:
    '{"active":"0.1.0-nightly.20261022.9-aaaaaaaaaaaa","createdRoot":true,"previous":"0.0.0-0123456789ab","profile":"dev-s10","releases":[{"id":"0.0.0-0123456789ab","runtime":"node-0123456789ab"},{"id":"0.1.0-nightly.20261022.9-aaaaaaaaaaaa","runtime":"node-0123456789ab"}],"schema":"maia.remote-install/v1","unit":"maia-node-dev-s10.service"}',
};

/** The same install as `firstInstall`, as a person or another tool saved it. */
const REWRITTEN =
  ' { "unit": "maia-node-dev-s10.service", "schema": "maia.remote-install/v1", "releases": [ { "runtime": "node-0123456789ab", "id": "0.0.0-0123456789ab" } ], "profile": "dev-s10", "createdRoot": true, "active": "0.0.0-0123456789ab", "note": "kept by hand" } ';

describe("install manifest", () => {
  it.each(Object.entries(FROZEN))(
    "reads the %s manifest an earlier Maia wrote",
    (_name, raw) => {
      const manifest = readInstallManifest(raw);
      expect(manifest).toBeDefined();
      expect(writeInstallManifest(manifest as never)).toBe(raw);
    },
  );

  it("reads by content: key order, whitespace and added keys do not matter", () => {
    expect(readInstallManifest(REWRITTEN)).toEqual(
      readInstallManifest(FROZEN.firstInstall),
    );
  });

  it.each([
    ["not JSON", "{"],
    ["another schema", FROZEN.firstInstall.replace("/v1", "/v2")],
    [
      "an ID Maia did not generate",
      FROZEN.firstInstall.replace("0.0.0-0123456789ab", "sk-live-SECRET"),
    ],
    [
      "a profile that is a path",
      FROZEN.firstInstall.replace("dev-s10", "../x"),
    ],
  ])("refuses %s", (_name, raw) => {
    expect(readInstallManifest(raw)).toBeUndefined();
  });
});
