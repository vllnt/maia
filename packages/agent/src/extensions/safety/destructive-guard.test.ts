import assert from "node:assert/strict";
import test from "node:test";

import { inspectDestructiveCommand } from "./destructive-guard.js";

const inspect = (command: string) =>
  inspectDestructiveCommand({
    command,
    cwd: "/Users/example/project",
    homeDir: "/Users/example",
    uid: 501,
  });

void test("blocks recursive deletion of protected roots", () => {
  assert.deepEqual(inspect("rm -rf ~"), {
    decision: "block",
    operation: "rm",
    reasonCode: "PROTECTED_ROOT_ERASURE",
  });
  assert.equal(inspect("sudo rm --recursive /root").decision, "block");
  assert.equal(inspect("find / -delete").decision, "block");
});

void test("allows bounded recursive deletion", () => {
  assert.deepEqual(inspect("rm -rf ./dist"), { decision: "allow" });
  assert.deepEqual(inspect("find ./dist -delete"), { decision: "allow" });
});
