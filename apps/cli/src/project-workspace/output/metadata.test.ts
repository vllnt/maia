import assert from "node:assert/strict";
import test from "node:test";

import type { ProjectRenamePreviewResult } from "@maiaos/sdk";

import {
  formatProjectMetadataResult,
  isProjectMetadataResult,
} from "./metadata.js";

void test("Project preview text omits the proof and blanks control bytes in the name", () => {
  const result: ProjectRenamePreviewResult = {
    actorId: "actor_local_user",
    commandId: "command_01",
    containerId: "container_01",
    expectedRevision: "1",
    expiresAt: "2026-08-21T00:02:00.000Z",
    inputDigest: `sha256:${"a".repeat(64)}`,
    issuedAt: "2026-08-21T00:00:00.000Z",
    method: "project.rename.preview",
    name: "Maia\u001B[2J",
    projectId: "project_01",
    proof: "p".repeat(43),
  };
  const output = { command: result.method, result };
  assert.equal(isProjectMetadataResult(output), true);
  assert.equal(isProjectMetadataResult({ command: "project.list" }), false);
  assert.equal(
    formatProjectMetadataResult(output),
    "container_01\tproject_01\t1\tMaia [2J\t2026-08-21T00:02:00.000Z\n",
  );
});
