import { existsSync, lstatSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { env } from "node:process";
import { fileURLToPath, URL } from "node:url";

import {
  ensureTrustedEvidenceDirectory,
  requireTrustedEvidencePath,
} from "./evidence-path-policy.mjs";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = resolve(packageRoot, "../..");
const artifactsRoot = resolve(repositoryRoot, ".artifacts");
const archiveRoot = resolve(artifactsRoot, "benchmarks");
const requiredEnvironment = [
  "MAIA_REAL_CODEX_EXECUTABLE",
  "MAIA_REAL_CODEX_SHA256",
  "MAIA_REAL_CODEX_VERSION",
];
const stagingPaths = [
  resolve(archiveRoot, "real-codex-v2-artifacts"),
  resolve(archiveRoot, "real-codex-v2-candidate.json"),
  resolve(archiveRoot, "real-codex-vitest.json"),
  resolve(archiveRoot, "real-codex-coding-vitest.json"),
];

requiredEnvironment.forEach((name) => {
  if (!env[name]) throw new Error(`Missing ${name}`);
});

ensureTrustedEvidenceDirectory(
  artifactsRoot,
  repositoryRoot,
  "The artifact root",
);
ensureTrustedEvidenceDirectory(
  archiveRoot,
  repositoryRoot,
  "The benchmark archive root",
);
stagingPaths.forEach((path) => {
  requireTrustedEvidencePath(path, archiveRoot, "A real Codex staging path");
  if (existsSync(path)) {
    const metadata = lstatSync(path);
    if (metadata.isSymbolicLink()) {
      throw new Error("A real Codex staging path must not be a symlink.");
    }
    rmSync(path, { force: true, recursive: metadata.isDirectory() });
  }
});
