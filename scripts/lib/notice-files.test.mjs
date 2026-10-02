import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { URL } from "node:url";

import {
  componentNoticeFiles,
  findNoticeFiles,
  readNoticeBodies,
} from "./notice-files.mjs";

const releases = [
  ...[
    "pi-coding-agent",
    "pi-ai",
    "pi-tui",
    "pi-telemetry",
    "pi-agent-core",
    "chord",
  ].map((name) => ({
    directory: "pi/0.87.1",
    license: "MIT",
    name: `@earendil-works/${name}`,
    version: "0.87.1",
  })),
  {
    directory: "standardwebhooks/1.1.1",
    license: "MIT",
    name: "standardwebhooks",
    version: "1.1.1",
  },
  {
    directory: "",
    license: "MIT",
    name: "data-uri-to-buffer",
    version: "4.0.1",
  },
];

/** @param {(root: string, dependency: string) => void} check */
const fixture = (check) => {
  const root = mkdtempSync(join(tmpdir(), "maia-notices-"));
  const dependency = join(root, "package");
  try {
    mkdirSync(dependency);
    cpSync(
      new URL("../../third-party", import.meta.url),
      join(root, "third-party"),
      { recursive: true },
    );
    cpSync(
      new URL(
        "../../node_modules/.pnpm/data-uri-to-buffer@4.0.1/node_modules/data-uri-to-buffer/README.md",
        import.meta.url,
      ),
      join(dependency, "README.md"),
    );
    check(root, dependency);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

releases.forEach((release) => {
  void test(`${release.name}: exact release and installed precedence`, () => {
    fixture((root, dependency) => {
      const notices = componentNoticeFiles(root, dependency, release);
      assert.equal(notices.length, release.directory === "" ? 1 : 2);
      assert.match(
        [...readNoticeBodies(notices, 1024 * 1024).values()].join("\n"),
        /Permission is hereby granted/u,
      );
      [
        { name: "unknown" },
        { version: "unknown" },
        { license: "ISC" },
        { license: undefined },
      ].forEach((changed) => {
        assert.throws(
          () =>
            componentNoticeFiles(root, dependency, { ...release, ...changed }),
          /does not ship/u,
        );
      });
      writeFileSync(join(dependency, "LICENSE"), "installed notice");
      rmSync(join(root, "third-party"), { recursive: true });
      rmSync(join(dependency, "README.md"));
      assert.deepEqual(componentNoticeFiles(root, dependency, release), [
        join(dependency, "LICENSE"),
      ]);
    });
  });
});

releases.forEach((release) => {
  void test(`${release.name}: tampered and missing notices fail closed`, () => {
    fixture((root, dependency) => {
      componentNoticeFiles(root, dependency, release).forEach((path) => {
        const backup = `${path}.backup`;
        cpSync(path, backup);
        writeFileSync(path, "tampered");
        assert.throws(
          () => componentNoticeFiles(root, dependency, release),
          /hash mismatch/u,
        );
        rmSync(path);
        assert.throws(
          () => componentNoticeFiles(root, dependency, release),
          /ENOENT/u,
        );
        cpSync(backup, path);
      });
    });
  });
});

void test("rejects empty, aggregate-overflow and oversized notices", () => {
  fixture((_root, dependency) => {
    const path = join(dependency, "LICENSE");
    writeFileSync(path, " \n\t");
    assert.throws(
      () => readNoticeBodies(findNoticeFiles(dependency), 1024),
      /must contain/u,
    );
    writeFileSync(path, "    ");
    writeFileSync(join(dependency, "NOTICE"), "notice");
    assert.throws(
      () => readNoticeBodies(findNoticeFiles(dependency), 8),
      /aggregate size bound/u,
    );
    writeFileSync(path, "x".repeat(1024 * 1024 + 1));
    assert.throws(
      () => findNoticeFiles(dependency),
      /exceeds the notice-file size bound/u,
    );
  });
});
