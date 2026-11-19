import assert from "node:assert/strict";
import test from "node:test";

import {
  checkFile,
  putAll,
  violationKeys,
  withFixture,
} from "../testing/fixture.mjs";

import { prefixCluster, prefixOf } from "./prefix-cluster.mjs";

const folder = "services/example/src/runtime";

void test("prefixes are the first two words of a module's subject", () => {
  assert.equal(prefixOf("native-host-frame"), "native-host");
  assert.equal(prefixOf("node-api"), "node-api");
  assert.equal(prefixOf("use-terminal-session-view"), "terminal-session");
  assert.equal(prefixOf("journal"), undefined);
  assert.equal(prefixOf("use-journal"), undefined);
});

void test("three siblings, tests, variants and one-word names stay below the threshold", () =>
  withFixture((root) => {
    putAll(root, [
      `${folder}/native-host-frame.ts`,
      `${folder}/native-host-frame.web.ts`,
      `${folder}/native-host-frame.test.ts`,
      `${folder}/native-host-state.ts`,
      `${folder}/native-host.ts`,
      `${folder}/native.ts`,
      `${folder}/testing/native-host-fixture.ts`,
    ]);
    assert.deepEqual(
      violationKeys(prefixCluster, { file: `${folder}/native-host.ts`, root }),
      [],
    );
  }));

void test("four siblings with a shared prefix, hooks included, form a sub-scope", () =>
  withFixture((root) => {
    putAll(root, [
      `${folder}/terminal-session-codec.ts`,
      `${folder}/terminal-session-machine.ts`,
      `${folder}/terminal-session.ts`,
      `${folder}/use-terminal-session-view.ts`,
      `${folder}/terminal-output.ts`,
    ]);
    const [violation] = checkFile(prefixCluster, {
      file: `${folder}/use-terminal-session-view.ts`,
      root,
    });
    assert.equal(violation?.key, `${folder}/terminal-session-*`);
    assert.equal(violation.count, 4);
    assert.equal(
      violation.messages[0],
      `Group the 4 files named terminal-session-* (or use-terminal-session-* for hooks) in ${folder} into a terminal-session/ sub-scope and drop the repeated prefix from their names (docs/contributing/source-organization.mdx#sub-scopes).`,
    );
    assert.deepEqual(
      violationKeys(prefixCluster, {
        file: `${folder}/terminal-output.ts`,
        root,
      }),
      [],
    );
  }));
