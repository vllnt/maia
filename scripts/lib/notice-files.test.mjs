import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { findNoticeFiles, readNoticeBodies } from "./notice-files.mjs";

void test("rejects an empty third-party license body", () => {
  const packageRoot = mkdtempSync(join(tmpdir(), "maia-notice-files-"));
  try {
    writeFileSync(join(packageRoot, "LICENSE"), " \n\t");
    assert.throws(
      () => readNoticeBodies(findNoticeFiles(packageRoot), 1024),
      /must contain a license or notice body/u,
    );
  } finally {
    rmSync(packageRoot, { force: true, recursive: true });
  }
});

void test("rejects aggregate notice overflow before reading bodies", () => {
  const packageRoot = mkdtempSync(join(tmpdir(), "maia-notice-files-"));
  try {
    writeFileSync(join(packageRoot, "LICENSE"), "    ");
    writeFileSync(join(packageRoot, "NOTICE"), "notice");
    const noticeFiles = findNoticeFiles(packageRoot);
    assert.throws(
      () => readNoticeBodies(noticeFiles, 8),
      /aggregate size bound/u,
    );
  } finally {
    rmSync(packageRoot, { force: true, recursive: true });
  }
});

void test("rejects an oversized third-party license before reading its body", () => {
  const packageRoot = mkdtempSync(join(tmpdir(), "maia-notice-files-"));
  try {
    writeFileSync(join(packageRoot, "LICENSE"), "x".repeat(1024 * 1024 + 1));
    assert.throws(
      () => findNoticeFiles(packageRoot),
      /exceeds the notice-file size bound/u,
    );
  } finally {
    rmSync(packageRoot, { force: true, recursive: true });
  }
});
