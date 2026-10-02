import assert from "node:assert/strict";
import test from "node:test";

import { exportFileFor, parseServeExportArguments } from "./serve-export.mjs";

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

void test("client routes load the single-page entry; assets keep their files", () => {
  assert.equal(exportFileFor("/"), "index.html");
  assert.equal(exportFileFor("/p/project_1"), "index.html");
  assert.equal(exportFileFor("/sessions"), "index.html");
  assert.equal(
    exportFileFor("/_expo/static/js/web/entry.js"),
    "_expo/static/js/web/entry.js",
  );
  assert.equal(exportFileFor("/missing.png"), "missing.png");
});
