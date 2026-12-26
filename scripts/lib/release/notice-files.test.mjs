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
    "pi-codemode",
    "pi-mcp",
    "chord",
  ].map((name) => ({
    // pi-mcp adds the MCP TypeScript SDK notice it ships under LICENSES/.
    embedded:
      name === "pi-mcp"
        ? ["LICENSES/modelcontextprotocol-typescript-sdk.txt"]
        : [],
    license: "MIT",
    name: `@earendil-works/${name}`,
    notices: name === "pi-mcp" ? 3 : 2,
    version: "1.0.0",
  })),
  {
    embedded: [],
    license: "MIT",
    name: "standardwebhooks",
    notices: 2,
    version: "1.1.1",
  },
  {
    embedded: [],
    license: "MIT",
    name: "data-uri-to-buffer",
    notices: 1,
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
      new URL("../../release/notices", import.meta.url),
      join(root, "scripts/release/notices"),
      { recursive: true },
    );
    cpSync(
      new URL(
        "../../../node_modules/.pnpm/data-uri-to-buffer@4.0.1/node_modules/data-uri-to-buffer/README.md",
        import.meta.url,
      ),
      join(dependency, "README.md"),
    );
    mkdirSync(join(dependency, "LICENSES"));
    cpSync(
      new URL(
        "../../../node_modules/.pnpm/@earendil-works+pi-mcp@1.0.0/node_modules/@earendil-works/pi-mcp/LICENSES/modelcontextprotocol-typescript-sdk.txt",
        import.meta.url,
      ),
      join(dependency, "LICENSES", "modelcontextprotocol-typescript-sdk.txt"),
    );
    check(root, dependency);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/**
 * An installed root notice replaces the retained ones; embedded notices stay.
 * @param {string} root
 * @param {string} dependency
 * @param {{ embedded: ReadonlyArray<string>; license?: string; name: string; version: string }} release
 */
const assertInstalledPrecedence = (root, dependency, release) => {
  writeFileSync(join(dependency, "LICENSE"), "installed notice");
  rmSync(join(root, "scripts/release/notices"), { recursive: true });
  rmSync(join(dependency, "README.md"));
  assert.deepEqual(componentNoticeFiles(root, dependency, release), [
    join(dependency, "LICENSE"),
    ...release.embedded.map((path) => join(dependency, path)),
  ]);
};

releases.forEach((release) => {
  void test(`${release.name}: exact release and installed precedence`, () => {
    fixture((root, dependency) => {
      const notices = componentNoticeFiles(root, dependency, release);
      assert.equal(notices.length, release.notices);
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
      assertInstalledPrecedence(root, dependency, release);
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
