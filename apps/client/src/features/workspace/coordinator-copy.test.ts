import assert from "node:assert/strict";
import test from "node:test";

import {
  COORDINATOR_ABSENT_LABEL,
  coordinatorResourceLabel,
} from "./coordinator-copy.ts";

void test("resource labels preserve exact identifiers and explain their type", () => {
  assert.equal(
    coordinatorResourceLabel("project_44daf046"),
    "Project ID: project_44daf046",
  );
  assert.equal(
    coordinatorResourceLabel("repository_123"),
    "Repository ID: repository_123",
  );
  assert.equal(coordinatorResourceLabel("acme/maiaos"), "ID: acme/maiaos");
  assert.equal(COORDINATOR_ABSENT_LABEL, "Workspace context unavailable");
});
