import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import {
  ensureTrustedEvidenceDirectory,
  requireTrustedEvidencePath,
} from "./evidence-path-policy.mjs";

/** @type {string[]} */
const temporaryRoots = [];

const makeTemporaryRoot = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-evidence-path-")));
  temporaryRoots.push(root);
  return root;
};

afterEach(() => {
  temporaryRoots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
});

it("creates and validates a missing trusted evidence directory", () => {
  const root = makeTemporaryRoot();
  const repository = join(root, "repository");
  const artifacts = join(repository, ".artifacts");
  mkdirSync(repository);

  ensureTrustedEvidenceDirectory(artifacts, repository, "artifact root");

  expect(realpathSync(artifacts)).toBe(artifacts);
});

it("accepts a regular in-root evidence path", () => {
  const root = makeTemporaryRoot();
  const repository = join(root, "repository");
  const artifacts = join(repository, ".artifacts");
  mkdirSync(artifacts, { recursive: true });
  const candidate = join(artifacts, "candidate.json");
  writeFileSync(candidate, "{}\n");

  expect(() => {
    requireTrustedEvidencePath(candidate, repository, "candidate");
  }).not.toThrow();
});

it("rejects an evidence path outside the authority root", () => {
  const root = makeTemporaryRoot();
  const repository = join(root, "repository");
  const outside = join(root, "outside");
  mkdirSync(repository);
  mkdirSync(outside);

  expect(() => {
    requireTrustedEvidencePath(
      join(outside, "candidate.json"),
      repository,
      "outside candidate",
    );
  }).toThrow("outside its trusted authority root");
});

it("rejects a symlinked evidence ancestor", () => {
  const root = makeTemporaryRoot();
  const repository = join(root, "repository");
  const outside = join(root, "outside");
  mkdirSync(repository);
  mkdirSync(outside);
  writeFileSync(join(outside, "candidate.json"), "{}\n");
  symlinkSync(outside, join(repository, "redirected"));

  expect(() => {
    requireTrustedEvidencePath(
      join(repository, "redirected", "candidate.json"),
      repository,
      "redirected candidate",
    );
  }).toThrow("symlinked or non-directory ancestor");
});
