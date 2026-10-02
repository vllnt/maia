import { chmod, lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { resolveBundledPiRpcArtifact } from "./session-open.js";
import { writePiRpcSettingsFile } from "./settings-file.js";

type PiSettingsManager = {
  readonly create: (
    cwd: string,
    agentDirectory: string,
  ) => { readonly getCacheWarmingMode: () => string };
};

const roots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...roots].map(async (root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const bundledPiSettingsManager = async (): Promise<PiSettingsManager> => {
  const packageRoot = dirname(
    dirname(dirname(resolveBundledPiRpcArtifact().entryPath)),
  );
  const loaded: unknown = await import(
    pathToFileURL(join(packageRoot, "dist", "core", "settings-manager.js")).href
  );
  const manager = (loaded as Record<string, PiSettingsManager | undefined>)
    .SettingsManager;
  if (manager === undefined) throw new Error("Pi has no SettingsManager.");
  return manager;
};

describe("node-private Pi RPC settings file", () => {
  it("turns the bundled Pi's prompt-cache warming off", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-pi-rpc-settings-"));
    roots.add(root);
    const agentDirectory = join(root, "agent");
    await mkdir(agentDirectory, { mode: 0o700 });
    await chmod(agentDirectory, 0o700);
    const settings = await bundledPiSettingsManager();
    expect(settings.create(root, agentDirectory).getCacheWarmingMode()).toBe(
      "streaming",
    );

    await Effect.runPromise(writePiRpcSettingsFile(agentDirectory));

    const metadata = await lstat(join(agentDirectory, "settings.json"));
    expect(metadata.mode & 0o777).toBe(0o600);
    expect(settings.create(root, agentDirectory).getCacheWarmingMode()).toBe(
      "off",
    );
  });
});
