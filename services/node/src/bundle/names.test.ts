import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import { NODE_BUNDLE_FILES } from "./index.js";

it("makes the launcher the package's bin and keeps the bundle a separate file", () => {
  const manifest = JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../package.json", import.meta.url)),
      "utf8",
    ),
  ) as { bin: Record<string, string> };
  expect(manifest.bin).toEqual({
    ["maia-node"]: `./dist/bin/${NODE_BUNDLE_FILES.launcher}`,
  });
  expect(NODE_BUNDLE_FILES.main).not.toBe(NODE_BUNDLE_FILES.launcher);
});
