import assert from "node:assert/strict";
import test from "node:test";

import { COORDINATOR_TOOL_OPERATIONS } from "@maiaos/sdk";

import { TOOL_ROUTES } from "./routes.js";

void test("every coordinator tool has a route, and no Routine mutation is one", () => {
  assert.deepEqual(
    [...TOOL_ROUTES.keys()].toSorted(),
    [...COORDINATOR_TOOL_OPERATIONS].toSorted(),
  );
  assert.deepEqual(
    [...TOOL_ROUTES.keys()].filter((operation) =>
      operation.startsWith("routine."),
    ),
    ["routine.list", "routine.runs", "routine.show"],
  );
});
