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

import { placePrebuiltProcessHost } from "./prebuilt-process-host.mjs";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const revision = "a".repeat(40);
const binary = "process host fixture\n";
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
 * A helper and its build metadata, as the machine that compiled it for
 * `target` leaves them, with the output path the bundle step expects.
 * @param {string} target
 * @param {Record<string, unknown>} [overrides]
 */
const makePrebuilt = async (target, overrides = {}) => {
  const root = await mkdtemp(join(tmpdir(), "maia-prebuilt-host-"));
  roots.push(root);
  const name = `maia-process-host-${target}`;
  const sourcePath = join(root, "built", name);
  const outputPath = join(root, "dist", "bin", name);
  await mkdir(dirname(sourcePath), { recursive: true });
  await writeFile(sourcePath, binary);
  await writeFile(
    `${sourcePath}.build.json`,
    JSON.stringify({
      artifact: { path: repositoryPath(outputPath), sha256: sha256(binary) },
      protocolVersion: 3,
      source: { revision },
      targetTriple: target,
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

const targets = ["linux-x64", "darwin-arm64"];

/** @param {string} target */
const otherTarget = (target) =>
  target === "linux-x64" ? "darwin-arm64" : "linux-x64";

test.each(targets)(
  "places the %s helper with its mode and its metadata beside the output",
  async (target) => {
    const { outputPath, sourcePath } = await makePrebuilt(target);
    const metadata = await placePrebuiltProcessHost(
      sourcePath,
      outputPath,
      target,
    );
    expect(metadata.targetTriple).toBe(target);
    expect(await readFile(outputPath, "utf8")).toBe(binary);
    const { mode } = await stat(outputPath);
    expect(mode % 0o1000).toBe(0o700);
    expect(await readFile(`${outputPath}.build.json`, "utf8")).toBe(
      await readFile(`${sourcePath}.build.json`, "utf8"),
    );
  },
);

test.each(targets)(
  "rejects a %s helper whose digest is not the one in its metadata",
  async (target) => {
    const { outputPath, sourcePath } = await makePrebuilt(target);
    await writeFile(sourcePath, "a different binary\n");
    await expect(
      placePrebuiltProcessHost(sourcePath, outputPath, target),
    ).rejects.toThrow(mismatch);
    expect(await exists(outputPath)).toBe(false);
  },
);

test.each(targets)(
  "rejects %s metadata for another output path",
  async (target) => {
    const { outputPath, sourcePath } = await makePrebuilt(target, {
      artifact: {
        path: `services/node/dist/bin/maia-process-host-${target}`,
        sha256: sha256(binary),
      },
    });
    await expect(
      placePrebuiltProcessHost(sourcePath, outputPath, target),
    ).rejects.toThrow(mismatch);
    expect(await exists(outputPath)).toBe(false);
  },
);

test.each(targets)(
  "rejects a %s helper whose metadata is for the other target",
  async (target) => {
    const { outputPath, sourcePath } = await makePrebuilt(target, {
      targetTriple: otherTarget(target),
    });
    await expect(
      placePrebuiltProcessHost(sourcePath, outputPath, target),
    ).rejects.toThrow(mismatch);
    expect(await exists(outputPath)).toBe(false);
  },
);

test.each(targets)(
  "rejects a %s helper placed as the other target",
  async (target) => {
    const { outputPath, sourcePath } = await makePrebuilt(target);
    await expect(
      placePrebuiltProcessHost(sourcePath, outputPath, otherTarget(target)),
    ).rejects.toThrow(mismatch);
    expect(await exists(outputPath)).toBe(false);
  },
);

test.each(targets)(
  "rejects %s metadata for another protocol version",
  async (target) => {
    const { outputPath, sourcePath } = await makePrebuilt(target, {
      protocolVersion: 2,
    });
    await expect(
      placePrebuiltProcessHost(sourcePath, outputPath, target),
    ).rejects.toThrow(mismatch);
  },
);

test.each(targets)(
  "accepts a %s helper from any build revision while the release pins none",
  async (target) => {
    const { outputPath, sourcePath } = await makePrebuilt(target, {
      source: { revision: "f".repeat(40) },
    });
    vi.stubEnv("MAIA_SOURCE_REVISION", "");
    await placePrebuiltProcessHost(sourcePath, outputPath, target);
    expect(await exists(outputPath)).toBe(true);
  },
);

test.each(targets)(
  "accepts a %s helper built from the pinned revision",
  async (target) => {
    const { outputPath, sourcePath } = await makePrebuilt(target);
    vi.stubEnv("MAIA_SOURCE_REVISION", revision);
    await placePrebuiltProcessHost(sourcePath, outputPath, target);
    expect(await exists(outputPath)).toBe(true);
  },
);

test.each(targets)(
  "rejects a %s helper built from another revision than the pinned one",
  async (target) => {
    const { outputPath, sourcePath } = await makePrebuilt(target, {
      source: { revision: "f".repeat(40) },
    });
    vi.stubEnv("MAIA_SOURCE_REVISION", revision);
    await expect(
      placePrebuiltProcessHost(sourcePath, outputPath, target),
    ).rejects.toThrow(
      `The prebuilt ${target} process host was not built from the pinned release revision ${revision}`,
    );
    expect(await exists(outputPath)).toBe(false);
  },
);

test.each(targets)(
  "rejects a %s helper whose metadata names no revision when one is pinned",
  async (target) => {
    const { outputPath, sourcePath } = await makePrebuilt(target, {
      source: {},
    });
    vi.stubEnv("MAIA_SOURCE_REVISION", revision);
    await expect(
      placePrebuiltProcessHost(sourcePath, outputPath, target),
    ).rejects.toThrow("pinned release revision");
    const { outputPath: secondOutput, sourcePath: secondSource } =
      await makePrebuilt(target, { source: undefined });
    await expect(
      placePrebuiltProcessHost(secondSource, secondOutput, target),
    ).rejects.toThrow("pinned release revision");
  },
);
