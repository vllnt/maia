import assert from "node:assert/strict";
import test from "node:test";

import type { ContainerListResult } from "@maiaos/sdk";

import { formatContainerResult, isContainerResult } from "./format.js";

const at = "2026-08-21T00:00:00.000Z";

void test("container text keeps one line per container and blanks control bytes", () => {
  const result: ContainerListResult = {
    items: [
      {
        createdAt: at,
        id: "container_01",
        name: "Personal\u001B[2J",
        revision: "1",
        schemaVersion: "maia.container/v1",
        updatedAt: at,
      },
    ],
    method: "container.list",
  };
  const output = { command: result.method, result };
  assert.equal(isContainerResult(output), true);
  assert.equal(isContainerResult({ command: "project.list" }), false);
  assert.equal(
    formatContainerResult(output),
    "container_01\tPersonal [2J\t1\n",
  );
});
