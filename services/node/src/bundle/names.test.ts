import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import { NODE_BUNDLE_FILES } from "./index.js";

it("makes the launcher the Node's bin and keeps the bundle a separate file; the model proxy's bin is its own bundle", () => {
  const manifest = JSON.parse(
    readFileSync(
      fileURLToPath(new URL("../../package.json", import.meta.url)),
      "utf8",
    ),
  ) as { bin: Record<string, string> };
  expect(manifest.bin).toEqual({
    ["maia-model-proxy"]: "./dist/bin/maia-model-proxy.mjs",
    ["maia-node"]: `./dist/bin/${NODE_BUNDLE_FILES.launcher}`,
  });
  expect(NODE_BUNDLE_FILES.main).not.toBe(NODE_BUNDLE_FILES.launcher);
  expect(Object.values(manifest.bin)).not.toContain(
    `./dist/bin/${NODE_BUNDLE_FILES.main}`,
  );
});
