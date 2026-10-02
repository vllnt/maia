import { chmod, lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { resolveBundledPiRpcArtifact } from "./session-open.js";
import { writePiRpcSettingsFile } from "./settings-file.js";

type PiSettings = { readonly getCacheWarmingMode: () => string };

type PiSettingsManager = {
  readonly create: (cwd: string, agentDirectory: string) => PiSettings;
};

type PiPackageManager = new (options: {
  readonly agentDir: string;
  readonly builtinExtensions: readonly string[];
  readonly cwd: string;
  readonly settingsManager: PiSettings;
}) => {
  readonly resolve: () => Promise<{
    readonly extensions: readonly {
      readonly enabled: boolean;
      readonly path: string;
    }[];
  }>;
};

const roots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...roots].map(async (root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const bundledPiModule = async (modulePath: string): Promise<unknown> => {
  const packageRoot = dirname(
    dirname(dirname(resolveBundledPiRpcArtifact().entryPath)),
  );
  return import(pathToFileURL(join(packageRoot, "dist", modulePath)).href);
};

const bundledPiSettingsManager = async (): Promise<PiSettingsManager> => {
  const loaded = await bundledPiModule("core/settings-manager.js");
  const manager = (loaded as Record<string, PiSettingsManager | undefined>)
    .SettingsManager;
  if (manager === undefined) throw new Error("Pi has no SettingsManager.");
  return manager;
};

const makeAgentDirectory = async (): Promise<{
  readonly agentDirectory: string;
  readonly root: string;
}> => {
  const root = await mkdtemp(join(tmpdir(), "maia-pi-rpc-settings-"));
  roots.add(root);
  const agentDirectory = join(root, "agent");
  await mkdir(agentDirectory, { mode: 0o700 });
  await chmod(agentDirectory, 0o700);
  return { agentDirectory, root };
};

describe("node-private Pi RPC settings file", () => {
  it("turns the bundled Pi's prompt-cache warming off", async () => {
    const { agentDirectory, root } = await makeAgentDirectory();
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

  it("disables every built-in extension the bundled Pi registers", async () => {
    const { agentDirectory, root } = await makeAgentDirectory();
    const settings = await bundledPiSettingsManager();
    const packages = (await bundledPiModule(
      "core/package-manager.js",
    )) as Record<string, PiPackageManager | undefined>;
    const extensions = (await bundledPiModule("extensions/index.js")) as Record<
      string,
      readonly { readonly name: string }[] | undefined
    >;
    const names = (extensions.builtInExtensions ?? [])
      .map(({ name }) => name)
      .toSorted();
    const resolveBuiltins = async () => {
      if (packages.DefaultPackageManager === undefined) {
        throw new Error("Pi has no DefaultPackageManager.");
      }
      const resolved = await new packages.DefaultPackageManager({
        agentDir: agentDirectory,
        builtinExtensions: names,
        cwd: root,
        settingsManager: settings.create(root, agentDirectory),
      }).resolve();
      return resolved.extensions
        .filter(({ path }) => path.startsWith("builtin:"))
        .map(({ enabled, path }) => ({ enabled, path }))
        .toSorted((left, right) => left.path.localeCompare(right.path));
    };
    expect(names).toEqual(["codemode", "llama.cpp", "mcp", "tool-search"]);
    expect(await resolveBuiltins()).toEqual(
      names.map((name) => ({ enabled: true, path: `builtin:${name}` })),
    );

    await Effect.runPromise(writePiRpcSettingsFile(agentDirectory));

    expect(await resolveBuiltins()).toEqual(
      names.map((name) => ({ enabled: false, path: `builtin:${name}` })),
    );
  });
});
