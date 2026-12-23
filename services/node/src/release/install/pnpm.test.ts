import { join } from "node:path";

import { layer } from "@effect/vitest";
import { Config, ConfigProvider, Effect, FileSystem } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { expect } from "vitest";

import {
  platformLayer,
  runningInstallIn,
  spawnerWithoutProcessList,
  stopProcess,
} from "../../testing/release-fixture.js";
import { runProcess } from "../base/index.js";

import { requireNoLivePnpm, runPnpm, runPnpmInstall } from "./pnpm.js";

const EMPTY_LOCKFILE = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .: {}
`;

type Scene = {
  readonly ambient: string;
  readonly marker: string;
  readonly path: string;
  readonly staging: string;
};

/**
 * A user home whose pnpm configuration is hostile: it names a registry nobody
 * should reach and a global hook that writes a marker file when pnpm loads it.
 */
const hostileScene = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const base = yield* fileSystem.makeTempDirectoryScoped({
    prefix: "maia-pnpm-",
  });
  const ambient = join(base, "ambient");
  const staging = join(base, "staging");
  const marker = join(base, "marker");
  const hook = join(base, "hook.cjs");
  yield* fileSystem.writeFileString(
    hook,
    `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nmodule.exports = { hooks: {} };\n`,
  );
  const settings = `registry: http://127.0.0.1:9/\nglobalPnpmfile: ${hook}\n`;
  yield* Effect.forEach(
    [
      join(ambient, ".config", "pnpm"),
      join(ambient, "Library", "Preferences", "pnpm"),
    ],
    (directory) =>
      fileSystem
        .makeDirectory(directory, { recursive: true })
        .pipe(
          Effect.andThen(
            fileSystem.writeFileString(
              join(directory, "config.yaml"),
              settings,
            ),
          ),
        ),
  );
  yield* fileSystem.makeDirectory(staging);
  yield* fileSystem.writeFileString(
    join(staging, "package.json"),
    '{"name":"probe","private":true,"version":"1.0.0"}\n',
  );
  yield* fileSystem.writeFileString(
    join(staging, "pnpm-lock.yaml"),
    EMPTY_LOCKFILE,
  );
  const path = yield* Config.String("PATH");
  return { ambient, marker, path, staging } satisfies Scene;
});

const withAmbient = (scene: Scene) =>
  ConfigProvider.layer(
    ConfigProvider.fromEnv({
      env: { ["HOME"]: scene.ambient, ["PATH"]: scene.path },
    }),
  );

const realVersion = (scene: Scene) =>
  runProcess(
    "pnpm",
    ChildProcess.make("pnpm", ["--version"], {
      cwd: scene.staging,
      env: { ["HOME"]: scene.staging, ["PATH"]: scene.path },
      extendEnv: false,
      stdin: "ignore",
    }),
    "30 seconds",
  ).pipe(Effect.map(({ stdout }) => stdout.trim()));

const unisolatedInstall = (scene: Scene) =>
  runProcess(
    "pnpm",
    ChildProcess.make("pnpm", ["install", "--frozen-lockfile"], {
      cwd: scene.staging,
      env: { ["CI"]: "true", ["HOME"]: scene.ambient, ["PATH"]: scene.path },
      extendEnv: false,
      stdin: "ignore",
    }),
    "2 minutes",
  );

const markerExists = (scene: Scene) =>
  FileSystem.FileSystem.use((fileSystem) => fileSystem.exists(scene.marker));

layer(platformLayer)("pnpm runner", (it) => {
  it.effect(
    "ignores the user's pnpm configuration: its global hook never runs and the registry is npm's",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const scene = yield* hostileScene;
        const version = yield* realVersion(scene);
        yield* unisolatedInstall(scene);
        expect(
          yield* markerExists(scene),
          "the control: the hostile hook runs when pnpm trusts the user's home",
        ).toBe(true);
        yield* fileSystem.remove(scene.marker);

        yield* runPnpmInstall(scene.staging, version).pipe(
          Effect.provide(withAmbient(scene)),
        );

        expect(yield* markerExists(scene)).toBe(false);
        expect(
          yield* fileSystem.exists(join(scene.staging, ".maia-pnpm")),
        ).toBe(false);
        const registry = yield* runPnpm(scene.staging, [
          "config",
          "get",
          "registry",
        ]).pipe(Effect.provide(withAmbient(scene)));
        expect(registry.stdout.trim()).toBe("https://registry.npmjs.org/");
      }),
    { timeout: 120_000 },
  );

  it.effect(
    "refuses a pnpm of another version before it installs anything",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const scene = yield* hostileScene;

        const error = yield* runPnpmInstall(scene.staging, "0.0.1").pipe(
          Effect.provide(withAmbient(scene)),
          Effect.flip,
        );

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain("pnpm 0.0.1");
        expect(yield* markerExists(scene)).toBe(false);
        expect(
          yield* fileSystem.exists(join(scene.staging, "node_modules")),
        ).toBe(false);
      }),
  );
});

/** A staging directory as the installer names it to pnpm: by its real path. */
const probeDirectory = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const base = yield* fileSystem.makeTempDirectoryScoped({
    prefix: "maia-probe-",
  });
  const directory = join(base, "versions", ".staging-1a");
  yield* fileSystem.makeDirectory(directory, { recursive: true });
  return { base, directory: yield* fileSystem.realPath(directory) };
});

layer(platformLayer)("the check for an earlier install", (it) => {
  it.effect(
    "finds a pnpm that names the directory, and clears once that pnpm stops",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* probeDirectory;
        const earlier = yield* runningInstallIn(directory);

        const error = yield* Effect.flip(requireNoLivePnpm(directory));

        expect(error).toMatchObject({
          code: "release_refused",
          retryable: true,
        });
        expect(error.message).toContain("still running");
        yield* stopProcess(earlier);
        yield* requireNoLivePnpm(directory);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "finds a pnpm that names the real path when asked through a link",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { base, directory } = yield* probeDirectory;
        const alias = join(base, "alias");
        yield* fileSystem.symlink(join(base, "versions"), alias);
        yield* runningInstallIn(directory);

        const error = yield* Effect.flip(
          requireNoLivePnpm(join(alias, ".staging-1a")),
        );

        expect(error).toMatchObject({
          code: "release_refused",
          retryable: true,
        });
      }).pipe(Effect.scoped),
  );

  it.effect("fails closed when the directory cannot be resolved", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(requireNoLivePnpm("/no/such/staging"));

      expect(error).toMatchObject({ code: "release_failed" });
    }),
  );

  it.effect("does not mistake another directory for the same one", () =>
    Effect.gen(function* () {
      const { directory } = yield* probeDirectory;
      yield* runningInstallIn(`${directory}b`);
      yield* runningInstallIn(`${directory}/inside`);
      yield* requireNoLivePnpm(directory);
    }).pipe(Effect.scoped),
  );

  it.effect("fails closed when the process list cannot be read", () =>
    Effect.gen(function* () {
      const { directory } = yield* probeDirectory;
      const error = yield* Effect.flip(requireNoLivePnpm(directory));

      expect(error).toMatchObject({ code: "release_failed" });
      expect(error.message).toContain("process list");
    }).pipe(Effect.provide(spawnerWithoutProcessList)),
  );
});
