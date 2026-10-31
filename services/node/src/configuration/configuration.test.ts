import { mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  prepareUserConfigurationRoot,
  readConfigurationFileHandle,
  sameConfigurationFileSnapshot,
} from "./index.js";

const roots: string[] = [];

const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-configuration-"));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("user configuration root", () => {
  it("creates a private directory and returns it as a user root", async () => {
    const path = join(await makeRoot(), "home");
    const root = await prepareUserConfigurationRoot(path);
    expect(root).toMatchObject({ trust: "user" });
    const created = await stat(path);
    expect(created.mode & 0o077).toBe(0);
  });

  it("accepts a directory that already exists", async () => {
    const path = join(await makeRoot(), "home");
    await prepareUserConfigurationRoot(path);
    await expect(prepareUserConfigurationRoot(path)).resolves.toMatchObject({
      trust: "user",
    });
  });
});

describe("configuration file reads", () => {
  it("reads a file within the byte limit", async () => {
    const path = join(await makeRoot(), "file.json");
    await writeFile(path, "{}");
    const handle = await open(path, "r");
    try {
      const contents = await readConfigurationFileHandle(handle, 128 * 1024);
      expect(contents.toString("utf8")).toBe("{}");
    } finally {
      await handle.close();
    }
  });

  it("fails closed on a file over the byte limit", async () => {
    const path = join(await makeRoot(), "file.json");
    await writeFile(path, "0123456789");
    const handle = await open(path, "r");
    try {
      await expect(
        readConfigurationFileHandle(handle, 4),
      ).rejects.toMatchObject({ code: "configuration_invalid" });
    } finally {
      await handle.close();
    }
  });

  it("tells a rewritten file from an unchanged one", async () => {
    const path = join(await makeRoot(), "file.json");
    await writeFile(path, "a");
    const before = await stat(path);
    expect(sameConfigurationFileSnapshot(before, await stat(path))).toBe(true);
    await writeFile(path, "longer");
    expect(sameConfigurationFileSnapshot(before, await stat(path))).toBe(false);
  });
});
