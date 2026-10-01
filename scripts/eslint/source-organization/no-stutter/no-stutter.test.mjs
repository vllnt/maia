import assert from "node:assert/strict";
import test from "node:test";

import { checkFile, put, withFixture } from "../testing/fixture.mjs";

import { noStutter } from "./no-stutter.mjs";

void test("the scope's main file, its tests and unrelated names pass", () =>
  withFixture((root) => {
    [
      "packages/example/src/native-host/native-host.ts",
      "packages/example/src/native-host/native-host.test.ts",
      "packages/example/src/native-host/native-host.web.tsx",
      "packages/example/src/native-host/frame.ts",
      "packages/example/src/native-host/native-hosting.ts",
      "packages/example/src/native-host/use-native-host.ts",
      "packages/example/src/native-host/index.ts",
      "apps/site/app/page/page.tsx",
    ].forEach((file) => {
      put(root, file);
      assert.deepEqual(checkFile(noStutter, { file, root }), [], file);
    });
  }));

void test("files and tests that repeat their folder get the shorter name", () =>
  withFixture((root) => {
    /** @type {ReadonlyArray<readonly [string, string]>} */
    const cases = [
      ["native-host/native-host-frame.ts", "frame.ts"],
      ["native-host/native-host-frame.test.ts", "frame.test.ts"],
      ["native-host/native-host-frame.web.tsx", "frame.web.tsx"],
      [
        "native-host/native-host-frame.integration.test.ts",
        "frame.integration.test.ts",
      ],
      ["terminal/use-terminal-session.ts", "use-session.ts"],
    ];
    cases.forEach(([file, suggestion]) => {
      const path = `packages/example/src/${file}`;
      put(root, path);
      assert.deepEqual(checkFile(noStutter, { file: path, root }), [
        {
          count: 1,
          key: path,
          messages: [
            `Rename ${path} to ${suggestion} in the same folder; the folder already names the scope, and only its main file is <folder>.ts (docs/source-organization.md#naming).`,
          ],
          suppressible: true,
        },
      ]);
    });
  }));
