import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  archiveStartupEvidence,
  defaultStartupEvidenceArchiveIo,
  isStartupEvidenceHistoryName,
  startupEvidenceArchivePolicy,
} from "./startup-evidence-archive.mjs";

const roots = /** @type {Array<string>} */ ([]);

/** @param {string} content */
const digestOf = (content) =>
  createHash("sha256").update(content).digest("hex");

const makeRoot = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-startup-archive-"));
  roots.push(root);
  return root;
};

/** @param {string} root */
const fixturePaths = (root) => ({
  historyDirectory: join(root, "history"),
  livePath: join(root, "node-startup.json"),
});

/**
 * @param {string} livePath
 * @param {string} content
 */
const writeLiveArtifact = (livePath, content) => {
  writeFileSync(livePath, content, { encoding: "utf8", mode: 0o600 });
};

/**
 * @param {string} historyDirectory
 * @param {string} prefix
 * @param {number} count
 */
const seedHistoryFiles = (historyDirectory, prefix, count) => {
  mkdirSync(historyDirectory, { mode: 0o700 });
  const now = Date.now();
  return Array.from({ length: count }, (_, index) => {
    const name = `node-startup-${prefix}${String(index)}.json`;
    const path = join(historyDirectory, name);
    writeFileSync(path, `old-${String(index)}\n`, { mode: 0o600 });
    const stamp = new Date(now - (count - index) * 1000);
    utimesSync(path, stamp, stamp);
    return name;
  });
};

afterEach(() => {
  roots.splice(0).map((root) => {
    rmSync(root, { force: true, recursive: true });
    return root;
  });
});

test("treats ENOENT as an absent live artifact", async () => {
  const { historyDirectory, livePath } = fixturePaths(makeRoot());
  await expect(
    archiveStartupEvidence({ historyDirectory, livePath }),
  ).resolves.toEqual({ archived: false });
  expect(existsSync(livePath)).toBe(false);
});

test("archives exclusively, verifies digest, and retains a bounded history", async () => {
  const { historyDirectory, livePath } = fixturePaths(makeRoot());
  const seeded = seedHistoryFiles(historyDirectory, "a".repeat(63), 8);
  const content = '{"schemaVersion":"maia.benchmark/node-startup-v5"}\n';
  writeLiveArtifact(livePath, content);
  const result = await archiveStartupEvidence({ historyDirectory, livePath });
  expect(result.archived).toBe(true);
  if (!result.archived) return;
  expect(result.digest).toBe(digestOf(content));
  expect(readFileSync(result.destination, "utf8")).toBe(content);
  expect(existsSync(livePath)).toBe(false);
  const remaining = readdirSync(historyDirectory).toSorted();
  expect(remaining).toHaveLength(
    startupEvidenceArchivePolicy.maximumHistoryFiles,
  );
  expect(remaining.every((name) => isStartupEvidenceHistoryName(name))).toBe(
    true,
  );
  expect(remaining.includes(seeded[0] ?? "")).toBe(false);
});

test("does not overwrite a colliding history name", async () => {
  const { historyDirectory, livePath } = fixturePaths(makeRoot());
  mkdirSync(historyDirectory, { mode: 0o700 });
  const content = '{"run":"live"}\n';
  const digest = digestOf(content);
  const colliding = join(historyDirectory, `node-startup-${digest}.json`);
  writeFileSync(colliding, '{"run":"prior"}\n', { mode: 0o600 });
  writeLiveArtifact(livePath, content);
  const result = await archiveStartupEvidence({ historyDirectory, livePath });
  expect(result.archived).toBe(true);
  expect(readFileSync(colliding, "utf8")).toBe('{"run":"prior"}\n');
  if (!result.archived) return;
  expect(result.destination).toBe(
    join(historyDirectory, `node-startup-${digest}-1.json`),
  );
  expect(readFileSync(result.destination, "utf8")).toBe(content);
  expect(existsSync(livePath)).toBe(false);
});

test("rejects a symlink live artifact and retains it", async () => {
  const root = makeRoot();
  const { historyDirectory, livePath } = fixturePaths(root);
  mkdirSync(historyDirectory, { mode: 0o700 });
  const target = join(root, "target.json");
  writeFileSync(target, '{"run":"target"}\n', { mode: 0o600 });
  symlinkSync(target, livePath);
  await expect(
    archiveStartupEvidence({ historyDirectory, livePath }),
  ).rejects.toThrow("The startup evidence is not a regular file.");
  expect(existsSync(livePath)).toBe(true);
  expect(readFileSync(target, "utf8")).toBe('{"run":"target"}\n');
});

test("rejects a symlink history root without repairing it", async () => {
  const root = makeRoot();
  const { historyDirectory, livePath } = fixturePaths(root);
  mkdirSync(join(root, "elsewhere"), { mode: 0o700 });
  symlinkSync(join(root, "elsewhere"), historyDirectory);
  writeLiveArtifact(livePath, '{"run":"live"}\n');
  await expect(
    archiveStartupEvidence({ historyDirectory, livePath }),
  ).rejects.toThrow(
    "The startup evidence history root is not a private directory.",
  );
  expect(existsSync(livePath)).toBe(true);
  expect(readFileSync(livePath, "utf8")).toBe('{"run":"live"}\n');
});

test("rejects a permissive history root without repairing it", async () => {
  const { historyDirectory, livePath } = fixturePaths(makeRoot());
  mkdirSync(historyDirectory, { mode: 0o777 });
  chmodSync(historyDirectory, 0o777);
  writeLiveArtifact(livePath, '{"run":"live"}\n');
  await expect(
    archiveStartupEvidence({ historyDirectory, livePath }),
  ).rejects.toThrow("The startup evidence history root has an unsafe mode.");
  expect(existsSync(livePath)).toBe(true);
  expect(readdirSync(historyDirectory)).toEqual([]);
});

test("fails closed on a non-ENOENT live observation error and retains the artifact", async () => {
  const { historyDirectory, livePath } = fixturePaths(makeRoot());
  writeLiveArtifact(livePath, '{"run":"live"}\n');
  const denied = Object.assign(new Error("permission denied"), {
    code: "EACCES",
  });
  await expect(
    archiveStartupEvidence({
      historyDirectory,
      io: {
        ...defaultStartupEvidenceArchiveIo,
        lstat: () => Promise.reject(denied),
      },
      livePath,
    }),
  ).rejects.toThrow("The startup evidence path could not be observed.");
  expect(existsSync(livePath)).toBe(true);
  expect(readFileSync(livePath, "utf8")).toBe('{"run":"live"}\n');
});

test("retains the live artifact when the archive write fails", async () => {
  const { historyDirectory, livePath } = fixturePaths(makeRoot());
  mkdirSync(historyDirectory, { mode: 0o700 });
  writeLiveArtifact(livePath, '{"run":"live"}\n');
  await expect(
    archiveStartupEvidence({
      historyDirectory,
      io: {
        ...defaultStartupEvidenceArchiveIo,
        writeAll: () =>
          Promise.reject(
            Object.assign(new Error("write failed"), { code: "EIO" }),
          ),
      },
      livePath,
    }),
  ).rejects.toThrow("write failed");
  expect(existsSync(livePath)).toBe(true);
  expect(readdirSync(historyDirectory)).toEqual([]);
});

test("retains the live artifact when destination fsync fails", async () => {
  const { historyDirectory, livePath } = fixturePaths(makeRoot());
  mkdirSync(historyDirectory, { mode: 0o700 });
  writeLiveArtifact(livePath, '{"run":"live"}\n');
  await expect(
    archiveStartupEvidence({
      historyDirectory,
      io: {
        ...defaultStartupEvidenceArchiveIo,
        syncFile: () =>
          Promise.reject(
            Object.assign(new Error("fsync failed"), { code: "EIO" }),
          ),
      },
      livePath,
    }),
  ).rejects.toThrow("fsync failed");
  expect(existsSync(livePath)).toBe(true);
  expect(readFileSync(livePath, "utf8")).toBe('{"run":"live"}\n');
});

test("retains the live artifact when its identity changes before commit", async () => {
  const { historyDirectory, livePath } = fixturePaths(makeRoot());
  mkdirSync(historyDirectory, { mode: 0o700 });
  writeLiveArtifact(livePath, '{"run":"live"}\n');
  await expect(
    archiveStartupEvidence({
      historyDirectory,
      io: {
        ...defaultStartupEvidenceArchiveIo,
        writeAll: async (handle, bytes) => {
          await defaultStartupEvidenceArchiveIo.writeAll(handle, bytes);
          writeFileSync(livePath, '{"run":"mutated"}\n', {
            encoding: "utf8",
            mode: 0o600,
          });
        },
      },
      livePath,
    }),
  ).rejects.toThrow("The live startup evidence changed before commit.");
  expect(existsSync(livePath)).toBe(true);
  expect(readFileSync(livePath, "utf8")).toBe('{"run":"mutated"}\n');
});

test("does not prune a symlink history name or unrelated JSON", async () => {
  const root = makeRoot();
  const { historyDirectory, livePath } = fixturePaths(root);
  mkdirSync(historyDirectory, { mode: 0o700 });
  const outside = join(root, "outside.json");
  writeFileSync(outside, '{"keep":true}\n', { mode: 0o600 });
  const unsafeName = `node-startup-${"b".repeat(64)}.json`;
  symlinkSync(outside, join(historyDirectory, unsafeName));
  writeFileSync(join(historyDirectory, "notes.json"), '{"no":true}\n', {
    mode: 0o600,
  });
  writeLiveArtifact(livePath, '{"run":"live"}\n');
  const result = await archiveStartupEvidence({ historyDirectory, livePath });
  expect(result.archived).toBe(true);
  expect(existsSync(join(historyDirectory, unsafeName))).toBe(true);
  expect(readFileSync(outside, "utf8")).toBe('{"keep":true}\n');
  expect(readFileSync(join(historyDirectory, "notes.json"), "utf8")).toBe(
    '{"no":true}\n',
  );
});

test("propagates a prune failure after the live artifact is archived", async () => {
  const { historyDirectory, livePath } = fixturePaths(makeRoot());
  seedHistoryFiles(historyDirectory, "c".repeat(63), 8);
  writeLiveArtifact(livePath, '{"run":"live"}\n');
  const digest = digestOf('{"run":"live"}\n');
  const archivedName = `node-startup-${digest}.json`;
  await expect(
    archiveStartupEvidence({
      historyDirectory,
      io: {
        ...defaultStartupEvidenceArchiveIo,
        unlink: async (path) => {
          if (path.endsWith(archivedName) || path === livePath) {
            await defaultStartupEvidenceArchiveIo.unlink(path);
            return;
          }
          throw Object.assign(new Error("prune denied"), { code: "EPERM" });
        },
      },
      livePath,
    }),
  ).rejects.toThrow("A startup evidence history file could not be removed.");
  expect(existsSync(join(historyDirectory, archivedName))).toBe(true);
});

test("rejects a hard-linked live artifact and retains it", async () => {
  const root = makeRoot();
  const { historyDirectory, livePath } = fixturePaths(root);
  mkdirSync(historyDirectory, { mode: 0o700 });
  writeLiveArtifact(livePath, '{"run":"live"}\n');
  linkSync(livePath, join(root, "alias.json"));
  await expect(
    archiveStartupEvidence({ historyDirectory, livePath }),
  ).rejects.toThrow("The startup evidence has an unsafe link count.");
  expect(existsSync(livePath)).toBe(true);
  expect(readFileSync(livePath, "utf8")).toBe('{"run":"live"}\n');
});
