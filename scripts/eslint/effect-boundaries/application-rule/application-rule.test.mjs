import assert from "node:assert/strict";
import test from "node:test";

import { ambientReads } from "../ambient-reads/index.mjs";
import { promiseOrchestration } from "../promise-orchestration/index.mjs";
import { restrictedImports } from "../restricted-imports/index.mjs";
import { reportsOf } from "../testing/fixture.mjs";

const facade = "packages/sdk/src/voice/orchestrator.ts";
const text = `export const load = async () => JSON.parse(await read());
`;

void test("an adapter file is exempt only from the capabilities it is allowed", () => {
  assert.deepEqual(reportsOf(promiseOrchestration, facade, text), []);
  assert.deepEqual(reportsOf(ambientReads, facade, text), ["jsonParse@1"]);
  assert.deepEqual(
    reportsOf(restrictedImports, facade, 'import "node:fs";\n'),
    ["fileSystem@1"],
  );
});

void test("the same code anywhere else is reported", () => {
  assert.deepEqual(
    reportsOf(
      promiseOrchestration,
      "packages/sdk/src/voice/orchestrator-copy.ts",
      text,
    ),
    ["asyncFunction@1", "await@1"],
  );
});

void test("an allowance covers one capability, not its whole rule", () => {
  assert.deepEqual(
    reportsOf(
      promiseOrchestration,
      facade,
      "export const wait = () => new Promise<void>((resolve) => resolve());\n",
    ),
    ["newPromise@1"],
  );
});
