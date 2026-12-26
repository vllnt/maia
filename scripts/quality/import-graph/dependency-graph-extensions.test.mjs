import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { makeTemporaryDirectory } from "../../lib/temporary-directory.mjs";

import {
  installedIn,
  isGraphSource,
  packageDirectory,
} from "./dependency-graph.mjs";

void test("an extension's own files are graph sources; its tests and the package's configs are not", () => {
  assert.deepEqual(
    [
      "extensions/maia/board/views/board.ts",
      "extensions/maia/board/views/board.test.ts",
      "extensions/vitest.config.mjs",
      "extensions/maia/board.ts",
    ].map((path) => isGraphSource(path)),
    [true, false, false, false],
  );
});

void test("an extension's file belongs to the extensions package: its installs and its tsconfig", () => {
  assert.deepEqual(
    ["extensions/maia/board/views/board.ts", "packages/sdk/src/index.ts"].map(
      (path) => packageDirectory(path),
    ),
    ["extensions", "packages/sdk"],
  );
  const root = makeTemporaryDirectory(join(tmpdir(), "graph-extensions-")).path;
  mkdirSync(join(root, "extensions", "node_modules", "some-dependency"), {
    recursive: true,
  });
  assert.equal(
    installedIn(root)(
      "extensions/maia/board/views/board.ts",
      "some-dependency",
    ),
    true,
  );
});
