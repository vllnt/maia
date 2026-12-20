import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import * as Schema from "effect/Schema";

import { setupFileSchema } from "./file.js";
import {
  codexOnly,
  fileOf,
  fixture,
  folder,
  PREVIEW,
  toCreate,
} from "./testing/setup-node.js";

test.after(() => {
  rmSync(folder, { force: true, recursive: true });
});

void test("an unknown key is refused naming the key, never its value", async () => {
  const run = fixture({ [PREVIEW]: toCreate });
  const path = fileOf("named", {
    apiKey: "sk-not-a-real-key",
    executors: ["codex-cli"],
    version: 1,
  });
  assert.equal(await run.run(["setup", "--config", path, "--dry-run"]), 64);
  assert.deepEqual(run.requests, []);
  assert.match(
    run.errors.join(""),
    /Option '--config' must not hold the key "apiKey"; its keys are "version", "executors" and "maxSessions"\./u,
  );
  assert.doesNotMatch(run.errors.join(""), /sk-not-a-real-key/u);
});

void test("the file is checked before any request, and no value of it is repeated", async () => {
  const cases: (readonly [string, unknown])[] = [
    [
      "secret",
      { apiKey: "sk-not-a-real-key", executors: ["codex-cli"], version: 1 },
    ],
    ["version", { executors: ["codex-cli"], version: 2 }],
    ["none", { executors: [], version: 1 }],
    ["twice", { executors: ["codex-cli", "codex-cli"], version: 1 }],
    ["unknown", { executors: ["other-cli"], version: 1 }],
    ["cap", { executors: ["codex-cli"], maxSessions: 65, version: 1 }],
    ["text", "not json"],
    ["large", { executors: ["codex-cli"], pad: "x".repeat(8192), version: 1 }],
  ];
  const paths = [
    ...cases.map(([name, content]) => fileOf(name, content)),
    join(folder, "absent.json"),
    folder,
  ];
  const runs = paths.map(async (path) => {
    const run = fixture({ [PREVIEW]: toCreate });
    assert.equal(await run.run(["setup", "--config", path, "--yes"]), 64, path);
    assert.deepEqual(run.requests, []);
    assert.match(run.errors.join(""), /Option '--config' must /u);
    assert.doesNotMatch(run.errors.join(""), /sk-not-a-real-key|other-cli/u);
  });
  await Promise.all(runs);
  const twoCaps = fixture({});
  assert.equal(
    await twoCaps.run(["setup", "--config", codexOnly, "--max-sessions", "2"]),
    64,
  );
  assert.match(
    twoCaps.errors.join(""),
    /Use one of '--config' or '--max-sessions'/u,
  );
});

void test("the file's Effect Schema yields its JSON Schema", () => {
  const { schema } = Schema.toJsonSchemaDocument(setupFileSchema, {
    onExcessProperty: "error",
  });
  assert.deepEqual(schema, {
    additionalProperties: false,
    properties: {
      executors: {
        items: { enum: ["claude-code", "codex-cli"], type: "string" },
        maxItems: 2,
        minItems: 1,
        type: "array",
        uniqueItems: true,
      },
      maxSessions: { maximum: 64, minimum: 1, type: "integer" },
      version: { enum: [1], type: "number" },
    },
    required: ["executors", "version"],
    type: "object",
  });
});
