import { expect, test } from "vitest";

import { nodeBundleFiles } from "../../../../scripts/lib/node-bundle-files.mjs";
import { NODE_BUNDLE_FILES } from "../../dist/bundle/index.js";

test("tooling names the same two files as the Node's own constant", () => {
  expect(nodeBundleFiles).toEqual(NODE_BUNDLE_FILES);
});
