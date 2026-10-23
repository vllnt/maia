import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, test, vi } from "vitest";

import { placePrebuiltLinuxProcessHost } from "./build-linux-process-host.mjs";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const revision = "a".repeat(40);
const binary = "linux helper fixture\n";
const roots = /** @type {Array<string>} */ ([]);

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

/** @param {string} content */
const sha256 = (content) => createHash("sha256").update(content).digest("hex");

/** @param {string} path */
const repositoryPath = (path) =>
  relative(repositoryRoot, path).split(sep).join("/");

/**
 * A helper and its build metadata, as a linux-x64 machine leaves them, with
 * the output path the bundle step expects.
 * @param {Record<string, unknown>} [overrides]
 */
const makePrebuilt = async (overrides = {}) => {
  const root = await mkdtemp(join(tmpdir(), "maia-prebuilt-host-"));
  roots.push(root);
  const sourcePath = join(root, "built", "maia-process-host-linux-x64");
  const outputPath = join(root, "dist", "bin", "maia-process-host-linux-x64");
  await mkdir(dirname(sourcePath), { recursive: true });
  await writeFile(sourcePath, binary);
  await writeFile(
    `${sourcePath}.build.json`,
    JSON.stringify({
      artifact: { path: repositoryPath(outputPath), sha256: sha256(binary) },
      protocolVersion: 3,
      source: { revision },
      targetTriple: "linux-x64",
      ...overrides,
    }),
  );
  return { outputPath, sourcePath };
};

/** @param {string} path */
const exists = (path) =>
  stat(path).then(
    () => true,
    () => false,
  );

const mismatch = /does not match its build metadata or output path/u;

test("places the helper, its mode and its metadata beside the output", async () => {
  const { outputPath, sourcePath } = await makePrebuilt();
  const metadata = await placePrebuiltLinuxProcessHost(sourcePath, outputPath);
  expect(metadata.targetTriple).toBe("linux-x64");
  expect(await readFile(outputPath, "utf8")).toBe(binary);
  const { mode } = await stat(outputPath);
  expect(mode % 0o1000).toBe(0o700);
  expect(await readFile(`${outputPath}.build.json`, "utf8")).toBe(
    await readFile(`${sourcePath}.build.json`, "utf8"),
  );
});

test("rejects a helper whose digest is not the one in its metadata", async () => {
  const { outputPath, sourcePath } = await makePrebuilt();
  await writeFile(sourcePath, "a different binary\n");
  await expect(
    placePrebuiltLinuxProcessHost(sourcePath, outputPath),
  ).rejects.toThrow(mismatch);
  expect(await exists(outputPath)).toBe(false);
});

test("rejects metadata for another output path", async () => {
  const { outputPath, sourcePath } = await makePrebuilt({
    artifact: {
      path: "services/node/dist/bin/maia-process-host-linux-x64",
      sha256: sha256(binary),
    },
  });
  await expect(
    placePrebuiltLinuxProcessHost(sourcePath, outputPath),
  ).rejects.toThrow(mismatch);
  expect(await exists(outputPath)).toBe(false);
});

test.each([
  ["target", { targetTriple: "darwin-arm64" }],
  ["protocol version", { protocolVersion: 2 }],
])("rejects metadata for another %s", async (_name, overrides) => {
  const { outputPath, sourcePath } = await makePrebuilt(overrides);
  await expect(
    placePrebuiltLinuxProcessHost(sourcePath, outputPath),
  ).rejects.toThrow(mismatch);
});

test("accepts any build revision while the release pins none", async () => {
  const { outputPath, sourcePath } = await makePrebuilt({
    source: { revision: "f".repeat(40) },
  });
  vi.stubEnv("MAIA_SOURCE_REVISION", "");
  await placePrebuiltLinuxProcessHost(sourcePath, outputPath);
  expect(await exists(outputPath)).toBe(true);
});

test("accepts a helper built from the pinned revision", async () => {
  const { outputPath, sourcePath } = await makePrebuilt();
  vi.stubEnv("MAIA_SOURCE_REVISION", revision);
  await placePrebuiltLinuxProcessHost(sourcePath, outputPath);
  expect(await exists(outputPath)).toBe(true);
});

test("rejects a helper built from another revision than the pinned one", async () => {
  const { outputPath, sourcePath } = await makePrebuilt({
    source: { revision: "f".repeat(40) },
  });
  vi.stubEnv("MAIA_SOURCE_REVISION", revision);
  await expect(
    placePrebuiltLinuxProcessHost(sourcePath, outputPath),
  ).rejects.toThrow(`pinned release revision ${revision}`);
  expect(await exists(outputPath)).toBe(false);
});

test("rejects a helper whose metadata names no revision when one is pinned", async () => {
  const { outputPath, sourcePath } = await makePrebuilt({ source: {} });
  vi.stubEnv("MAIA_SOURCE_REVISION", revision);
  await expect(
    placePrebuiltLinuxProcessHost(sourcePath, outputPath),
  ).rejects.toThrow("pinned release revision");
  const { outputPath: secondOutput, sourcePath: secondSource } =
    await makePrebuilt({ source: undefined });
  await expect(
    placePrebuiltLinuxProcessHost(secondSource, secondOutput),
  ).rejects.toThrow("pinned release revision");
});
