import assert from "node:assert/strict";
import test from "node:test";

import {
  applicationFile,
  messagesOf,
  reportsOf,
  testFile,
} from "../../effect-boundaries/testing/fixture.mjs";

import { ownedModuleMock } from "./owned-module-mock.mjs";

void test("accepts mocks of third-party modules and spies", () => {
  const text = `import { vi } from "vitest";
vi.mock("@anthropic-ai/claude-agent-sdk");
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
mock.module("ws");
const spy = vi.spyOn(process, "kill");
`;
  assert.deepEqual(reportsOf(ownedModuleMock, testFile(), text), []);
});

void test("rejects module mocks of relative, alias and workspace modules", () => {
  const text = `vi.mock("./reader.js");
vi.doMock("../ledger/index.js", () => ({}));
vi.mock(import("./writer.js"));
mock.module("@/lib/config");
t.mock.module("@maiaos/sdk", { namedExports: {} });
`;
  assert.deepEqual(reportsOf(ownedModuleMock, testFile(), text), [
    "ownedModule@1",
    "ownedModule@2",
    "ownedModule@3",
    "ownedModule@4",
    "ownedModule@5",
  ]);
  assert.deepEqual(
    reportsOf(ownedModuleMock, testFile("orders/testing/fixture.ts"), text)
      .length,
    5,
  );
});

void test("application code is out of scope and messages name the module", () => {
  assert.deepEqual(
    reportsOf(ownedModuleMock, applicationFile(), 'vi.mock("./a.js");\n'),
    [],
  );
  assert.deepEqual(
    messagesOf(ownedModuleMock, testFile(), 'vi.mock("./a.js");\n'),
    [
      "Do not replace the owned module ./a.js: run the real code and inject its narrow typed port, an Effect test Layer, real SQLite or a real loopback boundary instead (docs/contributing/testing.mdx#doubles).",
    ],
  );
});
