import assert from "node:assert/strict";
import test from "node:test";

import { parseMaiaUserToml } from "./maia-home.js";

void test("parses the bounded Maia user config.toml", () => {
  const parsed = parseMaiaUserToml(`
schema_version = 1

[runtime]
profile = "default"

[agent]
model = "openai-codex/gpt-5.6-luna"
thinking = "low"
`);
  assert.deepEqual(parsed, {
    agent: { model: "openai-codex/gpt-5.6-luna", thinking: "low" },
    runtime: { profile: "default" },
    schemaVersion: 1,
  });
});

void test("rejects unknown tables and missing schema_version", () => {
  assert.throws(
    () => parseMaiaUserToml(`[unknown]\nkey = "x"\n`),
    /Unknown Maia config.toml table/u,
  );
  assert.throws(
    () => parseMaiaUserToml(`[agent]\nmodel = "x"\n`),
    /schema_version/u,
  );
});
