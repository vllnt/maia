import assert from "node:assert/strict";
import test from "node:test";

import { parseMaiaConfig } from "@maiaos/sdk/config";

import { minimumLogLevel } from "./log-level.js";

const levelOf = (text: string) =>
  minimumLogLevel(parseMaiaConfig({ file: "/srv/maia/config.toml", text }));

void test("log.level names the least severe record a log writes, info when unset", () => {
  assert.equal(levelOf('[log]\nlevel = "error"\n'), "Error");
  assert.equal(levelOf('[log]\nlevel = "warn"\n'), "Warn");
  assert.equal(levelOf('[log]\nlevel = "info"\n'), "Info");
  assert.equal(levelOf('[log]\nlevel = "debug"\n'), "Debug");
  assert.equal(levelOf(""), "Info");
});
