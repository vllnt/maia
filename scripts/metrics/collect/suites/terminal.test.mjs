import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { builtSuites } from "../../compare/compare.mjs";
import { nodeBinary } from "../../terminal/runner.mjs";

import { nodeIdleSamples } from "./terminal.mjs";

void test(
  "measures each checkout's own built Node, so --base reads the base's",
  {
    skip: platform() !== "linux",
  },
  (context) => {
    const roots = ["base", "head"].map((side) =>
      mkdtempSync(join(tmpdir(), `maia-terminal-${side}-`)),
    );
    context.after(() => {
      roots.forEach((root) => {
        rmSync(root, { force: true, recursive: true });
      });
    });
    // Neither checkout has a build, so each sample names the Node it looked for.
    roots.forEach((root) => {
      const [sample] = nodeIdleSamples({ home: root, root });
      assert.equal(sample?.metric, "node.idle.memory.bytes");
      const reason = String(Reflect.get(sample ?? {}, "reason"));
      assert.ok(reason.includes(`no ${nodeBinary(root)}`), reason);
    });
  },
);

void test("builds both checkouts for the suites that start a built Node", () => {
  assert.ok(builtSuites.has("node"));
  assert.ok(builtSuites.has("terminal"));
});
