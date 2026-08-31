import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  beginDarwinG2SoakEvidenceAttempt,
  completeDarwinG2SoakEvidenceAttempt,
  stageDarwinG2SoakEvidenceAttempt,
  verifyDarwinG2SoakEvidenceAttempt,
} from "./darwin-g2-soak-evidence.mjs";

/**
 * @typedef {Readonly<{
 *   applicationSha256: string,
 *   attemptId: string,
 *   helperSha256: string,
 *   managerPid: number,
 *   schemaVersion: "maia.darwin-g2-soak-attempt/v1",
 *   soakSeconds: number,
 *   sourceRevision: string,
 *   startedAt: string,
 * }>} AttemptMarker
 */

const roots = /** @type {string[]} */ ([]);
const sourceRevision = "1".repeat(40);

const makeRoot = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-g2-evidence-"));
  roots.push(root);
  return root;
};

/** @param {string} directory @param {string} [suffix] @param {string} [authorityRoot] */
const attemptInput = (directory, suffix = "1", authorityRoot = directory) => ({
  applicationSha256: "a".repeat(64),
  attemptId: `00000000-0000-4000-8000-00000000000${suffix}`,
  authorityRoot,
  directory,
  helperSha256: "b".repeat(64),
  managerPid: 42,
  soakSeconds: 3600,
  sourceRevision,
  startedAt: "2026-08-15T20:00:00.000Z",
});

/** @param {AttemptMarker} marker */
const passedEvidence = (marker) => ({
  attempt: marker,
  phase: "qualified",
  schemaVersion: "maia.darwin-g2-soak/v1",
  sourceRevision,
  summary: { wallMilliseconds: 3_600_001 },
});

afterEach(() => {
  roots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
});

test("rejects a prior qualified record while a new attempt is pending", async () => {
  const directory = makeRoot();
  const priorEvidencePath = join(directory, "darwin-g2-soak-3600s.json");
  const prior = `${JSON.stringify({
    phase: "qualified",
    schemaVersion: "maia.darwin-g2-soak/v1",
    sourceRevision: "2".repeat(40),
  })}\n`;
  writeFileSync(priorEvidencePath, prior, { mode: 0o600 });

  const attempt = await beginDarwinG2SoakEvidenceAttempt(
    attemptInput(directory),
  );

  await expect(verifyDarwinG2SoakEvidenceAttempt(attempt)).rejects.toThrow(
    /still pending/u,
  );
  expect(readFileSync(priorEvidencePath, "utf8")).toBe(prior);
  expect(existsSync(attempt.pendingPath)).toBe(true);
  await attempt.evidenceHandle.close();
});

test("atomically completes the exact attempt and rejects the old identity", async () => {
  const directory = makeRoot();
  const first = await beginDarwinG2SoakEvidenceAttempt(attemptInput(directory));
  const completed = await completeDarwinG2SoakEvidenceAttempt({
    attempt: first,
    evidence: passedEvidence(first.marker),
  });

  expect(completed).toEqual(passedEvidence(first.marker));
  expect(existsSync(first.pendingPath)).toBe(false);
  await expect(verifyDarwinG2SoakEvidenceAttempt(first)).resolves.toEqual(
    passedEvidence(first.marker),
  );

  const second = await beginDarwinG2SoakEvidenceAttempt(
    attemptInput(directory, "2"),
  );
  expect(readFileSync(second.evidencePath).length).toBe(0);

  // Model a crash after the production durable write but before commit.
  await stageDarwinG2SoakEvidenceAttempt({
    attempt: second,
    evidence: passedEvidence(second.marker),
  });
  await expect(verifyDarwinG2SoakEvidenceAttempt(second)).rejects.toThrow(
    /still pending/u,
  );
  expect(JSON.parse(readFileSync(first.evidencePath, "utf8"))).toEqual(
    passedEvidence(first.marker),
  );
});

test("bounds retained immutable attempts until a clean rebuild", async () => {
  const directory = makeRoot();
  await ["1", "2"].reduce(
    (previous, suffix) =>
      previous.then(async () => {
        const attempt = await beginDarwinG2SoakEvidenceAttempt(
          attemptInput(directory, suffix),
        );
        await completeDarwinG2SoakEvidenceAttempt({
          attempt,
          evidence: passedEvidence(attempt.marker),
        });
      }),
    Promise.resolve(),
  );

  await expect(
    beginDarwinG2SoakEvidenceAttempt(attemptInput(directory, "3")),
  ).rejects.toThrow(/retention bound is full/u);
});

describe.each([
  [
    "malformed",
    /** @param {string} path */ (path) => {
      writeFileSync(path, "not-json\n", { mode: 0o600 });
    },
  ],
  [
    "foreign",
    /** @param {string} path */ (path) => {
      writeFileSync(path, '{"schemaVersion":"foreign"}\n', { mode: 0o600 });
    },
  ],
  [
    "symlink",
    /** @param {string} path @param {string} root */ (path, root) => {
      const target = join(root, "outside.json");
      writeFileSync(target, "{}\n", { mode: 0o600 });
      symlinkSync(target, path);
    },
  ],
])("%s pending marker", (_label, seedPending) => {
  test("fails closed without replacing the marker", async () => {
    const directory = makeRoot();
    const pendingPath = join(directory, "darwin-g2-soak-3600s.pending");
    seedPending(pendingPath, directory);

    await expect(
      beginDarwinG2SoakEvidenceAttempt(attemptInput(directory)),
    ).rejects.toThrow(/already pending/u);
    expect(existsSync(pendingPath)).toBe(true);
  });
});

test("rejects a symlinked evidence ancestor without writing outside", async () => {
  const authorityRoot = makeRoot();
  const outside = makeRoot();
  const symlinked = join(authorityRoot, "dist");
  symlinkSync(outside, symlinked);
  const directory = join(symlinked, "evidence");

  await expect(
    beginDarwinG2SoakEvidenceAttempt(
      attemptInput(directory, "1", authorityRoot),
    ),
  ).rejects.toThrow(/not a directory/u);
  expect(existsSync(join(outside, "evidence"))).toBe(false);
});

test("rejects evidence-root replacement after the attempt begins", async () => {
  const authorityRoot = makeRoot();
  const directory = join(authorityRoot, "dist", "evidence");
  const attempt = await beginDarwinG2SoakEvidenceAttempt(
    attemptInput(directory, "1", authorityRoot),
  );
  const moved = join(authorityRoot, "moved-evidence");
  renameSync(directory, moved);
  const outside = makeRoot();
  symlinkSync(outside, directory);

  await expect(
    completeDarwinG2SoakEvidenceAttempt({
      attempt,
      evidence: passedEvidence(attempt.marker),
    }),
  ).rejects.toThrow(/not a directory/u);
  expect(existsSync(join(outside, basename(attempt.evidencePath)))).toBe(false);
});

test("refuses completion after the pending marker identity changes", async () => {
  const directory = makeRoot();
  const attempt = await beginDarwinG2SoakEvidenceAttempt(
    attemptInput(directory),
  );
  writeFileSync(
    attempt.pendingPath,
    `${JSON.stringify({ ...attempt.marker, managerPid: 99 })}\n`,
    { mode: 0o600 },
  );

  await expect(
    completeDarwinG2SoakEvidenceAttempt({
      attempt,
      evidence: passedEvidence(attempt.marker),
    }),
  ).rejects.toThrow(/changed identity/u);
  expect(existsSync(attempt.pendingPath)).toBe(true);
  expect(readFileSync(attempt.evidencePath).length).toBe(0);
});
