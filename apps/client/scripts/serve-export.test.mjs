import assert from "node:assert/strict";
import test from "node:test";

import { parseServeExportArguments } from "./serve-export.mjs";

void test("requires one explicit non-privileged export server port", () => {
  assert.deepEqual(parseServeExportArguments(["--port", "50000"]), {
    port: 50_000,
  });
  [
    [],
    ["--port"],
    ["--port", "1023"],
    ["--port", "65536"],
    ["--port", "50.5"],
    ["--host", "127.0.0.1"],
  ].forEach((arguments_) => {
    assert.throws(
      () => parseServeExportArguments(arguments_),
      /requires --port/u,
    );
  });
});
