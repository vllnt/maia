import assert from "node:assert/strict";
import test from "node:test";

import {
  cachedFileSystem,
  describeSourceFile,
  isImplementation,
  parseFileName,
  sourceLocation,
  subjectOf,
} from "./source-file.mjs";

void test("normalizes Windows and absolute workspace paths without matching unrelated paths", () => {
  assert.deepEqual(
    sourceLocation("C:\\repo\\packages\\sdk\\src\\scope\\index.ts"),
    {
      file: "scope/index.ts",
      root: "packages/sdk/src",
      workspace: "packages/sdk",
    },
  );
  assert.equal(sourceLocation("/repo/vendor/src/value.ts"), undefined);
  assert.equal(sourceLocation("/repo/apps/docs/content/page.mdx"), undefined);
});

void test("an extension's own folder is a source root of the extensions package", () => {
  assert.deepEqual(
    sourceLocation("/repo/extensions/maia/board/views/board.test.ts"),
    {
      file: "views/board.test.ts",
      root: "extensions/maia/board",
      workspace: "extensions",
    },
  );
  assert.equal(
    describeSourceFile("extensions/maia/board/extension.test.ts")?.sourceRoot,
    "extensions/maia/board",
  );
  assert.equal(sourceLocation("extensions/vitest.config.mjs"), undefined);
  assert.equal(sourceLocation("extensions/maia/board.ts"), undefined);
});

void test("file names separate stem, platform variant, test kind and declarations", () => {
  assert.deepEqual(parseFileName("voice-session.web.test.tsx"), {
    declaration: false,
    platform: "web",
    stem: "voice-session",
    test: true,
  });
  assert.deepEqual(parseFileName("reader.integration.test.ts"), {
    declaration: false,
    stem: "reader",
    test: true,
  });
  assert.equal(parseFileName("ambient.d.ts")?.declaration, true);
  assert.equal(parseFileName("vite.config.ts")?.stem, "vite.config");
  assert.equal(parseFileName("operation.test-support.ts")?.test, false);
  assert.equal(parseFileName("README.md"), undefined);
  assert.equal(subjectOf("use-voice-session"), "voice-session");
  assert.equal(subjectOf("user-profile"), "user-profile");
});

void test("only production modules count as implementation files", () => {
  /** @param {string} file */
  const counted = (file) => {
    const source = describeSourceFile(`/repo/${file}`);
    assert.ok(source, file);
    return isImplementation(source);
  };
  assert.equal(counted("packages/sdk/src/voice/relay.ts"), true);
  assert.equal(counted("packages/sdk/src/bin/main.ts"), true);
  [
    "packages/sdk/src/voice/index.ts",
    "packages/sdk/src/voice/relay.test.ts",
    "packages/sdk/src/voice/relay.d.ts",
    "packages/sdk/src/voice/testing/relay-fixture.ts",
    "apps/client/src/app/settings/_layout.tsx",
  ].forEach((file) => {
    assert.equal(counted(file), false, file);
  });
});

void test("a batch file system reads each directory once", () => {
  let reads = 0;
  const fileSystem = cachedFileSystem({
    readDirectory: () => {
      reads += 1;
      return [{ name: "a.ts", type: "file" }];
    },
    stat: () => "file",
  });
  fileSystem.readDirectory("/x");
  fileSystem.readDirectory("/x");
  assert.equal(reads, 1);
});
