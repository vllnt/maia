import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { ConfigProvider, Effect, FileSystem, Layer } from "effect";

import { installRelease, layoutOf } from "../../release/index.js";
import {
  CANARY_2,
  FAKE_TAGS,
  fakePnpmScript,
  fakeReleases,
  fakeSource,
  makeHome,
  NIGHTLY_1,
  NIGHTLY_2,
  platformLayer,
  type PnpmBehavior,
  type ReleaseWorld,
  spawnerLayer,
} from "../release-fixture/index.js";

import { crashingFileSystem } from "./crashing-file-system.js";
export {
  CANARY_2,
  FAKE_PNPM_VERSION,
  FAKE_TAGS,
  type FakeAssets,
  fakeAssets,
  fakeReleases,
  fakeSource,
  NIGHTLY_1,
  NIGHTLY_2,
  NIGHTLY_3,
  NIGHTLY_4,
  type SourceCalls,
} from "../release-fixture/index.js";
export { type PnpmBehavior } from "../release-fixture/index.js";
export { type ReleaseWorld } from "../release-fixture/index.js";
export {
  platformLayer,
  runningInstallIn,
  spawnerLayer,
  spawnerProbing,
  spawnerWithoutProcessList,
  stopProcess,
} from "../release-fixture/index.js";
export {
  databasePathOf,
  holdProfile,
  names,
  PROFILE,
  selectionOf,
  setVerdict,
} from "../release-fixture/index.js";

const FAKE_BUNDLE = `import { readFileSync } from "node:fs";
import { join } from "node:path";
const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const [command, subcommand, , profile] = process.argv.slice(2);
if (command === "--version") {
  process.stdout.write(manifest.version + "\\n");
} else if (command === "state" && subcommand === "check") {
  let verdict = "absent";
  let schemaVersion;
  let declared = true;
  try {
    const root = process.env.XDG_STATE_HOME ?? /^root = "(.+)"$/mu.exec(readFileSync(join(process.env.MAIA_HOME, "config.toml"), "utf8"))[1];
    const [found, schema] = readFileSync(join(root, "verdict"), "utf8").trim().split(" ");
    verdict = found;
    schemaVersion = schema === undefined ? undefined : Number(schema);
  } catch {}
  if (verdict === "unguarded") {
    verdict = "absent";
    declared = false;
  }
  if (verdict === "legacy") {
    process.stderr.write(JSON.stringify({ error: { code: "command_not_implemented", message: "Command 'state' is not implemented.", retryable: false }, ok: false }) + "\\n");
    process.exit(64);
  }
  const database = { present: verdict !== "absent", verdict };
  if (schemaVersion !== undefined) database.schemaVersion = schemaVersion;
  const result = { command: "state.check", profiles: [{ database, profile }], reads: { schemaVersion: 1 }, schema: "maia.state-check/v1", version: manifest.version };
  if (declared) result.startGuard = true;
  process.stdout.write(JSON.stringify({ ok: true, result }) + "\\n");
} else {
  process.stderr.write(JSON.stringify({ error: { code: "command_not_implemented", message: "Command is not implemented.", retryable: false }, ok: false }) + "\\n");
  process.exitCode = 64;
}
`;

const writeFakeTools = (base: string, binDirectory: string, log: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const bundle = join(base, "bundle.mjs");
    yield* fileSystem.writeFileString(bundle, FAKE_BUNDLE);
    yield* fileSystem.writeFileString(log, "");
    return (behavior: PnpmBehavior) =>
      fileSystem.writeFileString(
        join(binDirectory, "pnpm"),
        fakePnpmScript({ behavior, bundle, log }),
        { mode: 0o755 },
      );
  });

/**
 * A temporary Maia home whose `config.toml` sets `runtime.root` to a folder
 * beside it, and a `pnpm` that pretends to
 * install: it checks its arguments, logs its environment and lays down the
 * same tree a frozen install of the release does.
 */
export const releaseWorld = (behavior: PnpmBehavior = "ok") =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const base = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "maia-rel-",
    });
    const home = join(base, "home");
    const binDirectory = join(base, "fake-bin");
    const runtimeRoot = join(base, "rt");
    yield* makeHome({ binDirectory, home, runtimeRoot });
    const log = join(base, "pnpm.log");
    yield* (yield* writeFakeTools(base, binDirectory, log))(behavior);
    return {
      ambientHome: base,
      binDirectory,
      configuration: ConfigProvider.layer(
        ConfigProvider.fromEnv({
          env: { ["HOME"]: base, ["PATH"]: `${binDirectory}:/usr/bin:/bin` },
        }),
      ),
      home,
      layout: layoutOf(home),
      log,
      runtimeRoot,
    } satisfies ReleaseWorld;
  });

/** The real file system and processes, except that changing file operations fail after `allowed`. */
export const crashingServices = (
  allowed: number,
  mode: "clean" | "torn" = "clean",
) => {
  const crashing = crashingFileSystem(allowed, mode);
  return {
    operations: crashing.operations,
    services: Layer.mergeAll(
      crashing.layer.pipe(Layer.provide(NodeFileSystem.layer)),
      spawnerLayer,
    ),
  };
};

/** A world with these versions already installed. */
export const seeded = (
  versions: readonly string[] = [NIGHTLY_1, NIGHTLY_2, CANARY_2],
) =>
  Effect.gen(function* () {
    const world = yield* releaseWorld();
    yield* Effect.forEach(
      versions,
      (request) =>
        installRelease({
          layout: world.layout,
          platform: "darwin-arm64",
          request,
        }).pipe(
          Effect.provide(fakeSource(fakeReleases, FAKE_TAGS)),
          Effect.provide(platformLayer),
          Effect.provide(world.configuration),
        ),
      { discard: true },
    );
    return world;
  });
