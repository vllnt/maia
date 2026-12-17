import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import {
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  type PlatformError,
} from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import {
  type ChildProcessHandle,
  ChildProcessSpawner,
  make as makeSpawner,
} from "effect/process/ChildProcessSpawner";

import {
  installRelease,
  layoutOf,
  readStatus,
  type ReleaseLayout,
  ReleaseSource,
} from "../release/index.js";
import { acquireProcessOwnedLock, ProfilePaths } from "../runtime/index.js";

import { crashingFileSystem } from "./crashing-file-system.js";

export const NIGHTLY_1 = "0.1.0-nightly.20261023.1";
export const NIGHTLY_2 = "0.1.0-nightly.20261023.2";
export const NIGHTLY_3 = "0.1.0-nightly.20261024.1";
export const NIGHTLY_4 = "0.1.0-nightly.20261025.1";
export const CANARY_2 = "0.1.0-canary.2";

/** The published package names, as `RELEASE_PACKAGES` in scripts/release orders them. */
const PACKAGES = [
  "protocol",
  "sdk",
  "agent",
  "node",
  "client-core",
  "cli",
] as const;

export type FakeAssets = ReadonlyMap<string, Uint8Array>;

const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** The pnpm version the fake `pnpm` reports and a release names by default. */
export const FAKE_PNPM_VERSION = "11.20.0";

const projectAsset = (
  version: string,
  pnpm: string,
  pinned: boolean,
): string => {
  const specs = Object.fromEntries(
    PACKAGES.map((name) => [
      `@maiaos/${name}`,
      `file:tarballs/maiaos-${name}-${version}.tgz`,
    ]),
  );
  const packageManager = pinned ? { packageManager: `pnpm@${pnpm}` } : {};
  return JSON.stringify({
    files: {
      lockfile: `lock for ${version}\n`,
      packageJson: `${JSON.stringify({ dependencies: specs, name: "maia-install-check", ...packageManager, private: true, version: "0.0.0" })}\n`,
      workspace: `overrides:\n${Object.entries(specs)
        .map(([id, spec]) => `  "${id}": "${spec}"\n`)
        .join("")}`,
    },
    format: "maia.release-project/v1",
    pnpm,
  });
};

/**
 * The files a release holds: one tarball per published package, the install project and the list
 * of their digests. `pnpm` is the version the project names, in its
 * `packageManager` too unless `pinned` is false, as releases before that pin.
 */
export const fakeAssets = (
  version: string,
  {
    pinned = true,
    pnpm = FAKE_PNPM_VERSION,
  }: { readonly pinned?: boolean; readonly pnpm?: string } = {},
): Map<string, Uint8Array> => {
  const files = new Map<string, Uint8Array>(
    PACKAGES.map((name) => [
      `maiaos-${name}-${version}.tgz`,
      Buffer.from(`tarball ${name} ${version}`),
    ]),
  );
  files.set(
    "maia-install.json",
    Buffer.from(projectAsset(version, pnpm, pinned)),
  );
  const sums = [...files]
    .map(([name, bytes]) => `${sha256(bytes)}  ${name}\n`)
    .join("");
  files.set("SHA256SUMS", Buffer.from(sums));
  return files;
};

export type SourceCalls = string[];

/** A source that serves these releases and dist-tags and records each request. */
export const fakeSource = (
  releases: ReadonlyMap<string, FakeAssets>,
  tags: Readonly<Record<string, string>>,
  calls: SourceCalls = [],
) =>
  Layer.succeed(
    ReleaseSource,
    ReleaseSource.of({
      fetchAsset: (version, name) => {
        calls.push(`asset ${version} ${name}`);
        const bytes = releases.get(version)?.get(name);
        return bytes === undefined
          ? Effect.die(new Error(`No fake asset ${name} for ${version}`))
          : Effect.succeed(bytes);
      },
      resolveChannel: (channel) => {
        calls.push(`channel ${channel}`);
        const version = tags[channel];
        return version === undefined
          ? Effect.die(new Error(`No fake tag ${channel}`))
          : Effect.succeed(version);
      },
    }),
  );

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

export type PnpmBehavior =
  | "fail"
  | "hard-link-helper"
  | "hard-link-linux-helper"
  | "link-main-outside"
  | "link-outside"
  | "no-main-bundle"
  | "ok"
  | "pnpm-12"
  | "pnpm-12-offline";

/**
 * What `pnpm --version` prints. pnpm 12, as installed or through Corepack,
 * runs the exact pnpm the project's `packageManager` names and its own
 * version without one; offline, it cannot fetch the pinned pnpm and fails
 * as real pnpm 12 does. The other behaviors are the release's pnpm.
 */
const versionScript = (behavior: PnpmBehavior): string => {
  const pinned = `pinned=$(sed -n 's/.*"packageManager":"pnpm@\\([0-9.]*\\)".*/\\1/p' package.json)`;
  if (behavior === "pnpm-12")
    return `[ "$*" = "--version" ] && { ${pinned}; echo "\${pinned:-12.26.0}"; exit 0; }`;
  if (behavior === "pnpm-12-offline")
    return `[ "$*" = "--version" ] && { ${pinned}; [ -n "$pinned" ] && { echo "Failed to resolve pnpm@$pinned in package mirror" >&2; exit 1; }; echo 12.26.0; exit 0; }`;
  return `[ "$*" = "--version" ] && { echo '${FAKE_PNPM_VERSION}'; exit 0; }`;
};

const fakePnpmScript = (input: {
  readonly behavior: PnpmBehavior;
  readonly bundle: string;
  readonly log: string;
}) => `#!/bin/sh
{ printf 'args:'; printf ' %s' "$@"; printf '\\n'; printf 'cwd:%s\\n' "$PWD"; env | sort | sed 's/^/env:/'; } >> '${input.log}'
${versionScript(input.behavior)}
case "$*" in "install --frozen-lockfile --ignore-scripts"*) ;; *) exit 2 ;; esac
[ '${input.behavior}' = fail ] && { echo "ERR_PNPM_LOCKFILE_CONFIG_MISMATCH" >&2; exit 1; }
version=$(sed -n 's/^lock for \\(.*\\)$/\\1/p' pnpm-lock.yaml | head -1)
for name in ${PACKAGES.join(" ")}; do
  mkdir -p "node_modules/@maiaos/$name/dist/bin"
  printf '{"version":"%s"}\\n' "$version" > "node_modules/@maiaos/$name/package.json"
done
printf 'import "./maia-node-main.mjs";\\n' > node_modules/@maiaos/node/dist/bin/maia-node.mjs
[ '${input.behavior}' = no-main-bundle ] || cp '${input.bundle}' node_modules/@maiaos/node/dist/bin/maia-node-main.mjs
cp '${input.bundle}' node_modules/@maiaos/cli/dist/bin/maia.mjs
helper=node_modules/@maiaos/node/dist/bin/maia-process-host-darwin-arm64
linux_helper=node_modules/@maiaos/node/dist/bin/maia-process-host-linux-x64
printf 'helper' > "$helper"
printf 'helper' > "$linux_helper"
[ '${input.behavior}' = hard-link-helper ] && ln "$helper" "$helper.link"
[ '${input.behavior}' = hard-link-linux-helper ] && ln "$linux_helper" "$linux_helper.link"
outside='${dirname(input.log)}/outside'
[ '${input.behavior}' = link-main-outside ] && mkdir -p "$outside" && mv node_modules/@maiaos/node/dist/bin/maia-node-main.mjs "$outside/main.mjs" && ln -s "$outside/main.mjs" node_modules/@maiaos/node/dist/bin/maia-node-main.mjs
[ '${input.behavior}' = link-outside ] && mkdir -p "$outside" && mv node_modules/@maiaos/node "$outside/node" && ln -s "$outside/node" node_modules/@maiaos/node
exit 0
`;

export type ReleaseWorld = {
  /** The user's home as the code under test sees it: the one pnpm must not use. */
  readonly ambientHome: string;
  readonly binDirectory: string;
  readonly configuration: Layer.Layer<never>;
  readonly home: string;
  readonly layout: ReleaseLayout;
  readonly log: string;
  readonly runtimeRoot: string;
};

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

/** Makes `home`, `binDirectory` and `runtimeRoot`, and a `config.toml` naming the root. */
const makeHome = (paths: {
  readonly binDirectory: string;
  readonly home: string;
  readonly runtimeRoot: string;
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* Effect.forEach(Object.values(paths), (path) =>
      fileSystem.makeDirectory(path, { mode: 0o700 }),
    );
    yield* fileSystem.writeFileString(
      join(paths.home, "config.toml"),
      `[runtime]\nroot = ${JSON.stringify(paths.runtimeRoot)}\n`,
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

/** The real child processes the release code runs on in tests. */
export const spawnerLayer = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

/**
 * A process that looks like a pnpm install in `directory`: it names the
 * directory in `--dir`, as the installer does, and runs until a test stops it
 * or its scope closes.
 */
export const runningInstallIn = (directory: string) =>
  ChildProcessSpawner.use((spawner) =>
    spawner.spawn(
      ChildProcess.make("sh", ["-c", "sleep 60; :", "sh", "--dir", directory], {
        stderr: "ignore",
        stdin: "ignore",
        stdout: "ignore",
      }),
    ),
  );

/** Stops a process and waits until it has gone. */
export const stopProcess = (handle: ChildProcessHandle) =>
  handle.kill().pipe(Effect.andThen(handle.exitCode), Effect.ignore);

/** The real child processes, except that `pgrep` fails as it does when the process list is unreadable. */
export const spawnerWithoutProcessList = Layer.effect(
  ChildProcessSpawner,
  Effect.gen(function* () {
    const real = yield* ChildProcessSpawner;
    return makeSpawner((command) =>
      real.spawn(
        command._tag === "StandardCommand" &&
          command.command === "/usr/bin/pgrep"
          ? ChildProcess.make("sh", ["-c", "exit 3"])
          : command,
      ),
    );
  }),
).pipe(Layer.provide(spawnerLayer));

/** The real child processes, except that `beforeProbe` runs as `pgrep` starts, between a check and what follows it. */
export const spawnerProbing = (
  beforeProbe: Effect.Effect<void, PlatformError.PlatformError>,
) =>
  Layer.effect(
    ChildProcessSpawner,
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner;
      return makeSpawner((command) =>
        (command._tag === "StandardCommand" &&
        command.command === "/usr/bin/pgrep"
          ? beforeProbe
          : Effect.void
        ).pipe(Effect.andThen(real.spawn(command))),
      );
    }),
  ).pipe(Layer.provide(spawnerLayer));

/** The real file system and child processes the release code runs on in tests. */
export const platformLayer = Layer.mergeAll(NodeFileSystem.layer, spawnerLayer);

/** Sets what the fake build in a profile's runtime root says `state check` finds. */
export const setVerdict = (
  world: ReleaseWorld,
  verdict: string,
  schemaVersion?: number,
) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.writeFileString(
      join(world.runtimeRoot, "verdict"),
      `${verdict}${schemaVersion === undefined ? "" : ` ${String(schemaVersion)}`}\n`,
    ),
  );

export const PROFILE = "default";

/** The sorted names in a folder; none when it does not exist. */
export const names = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readDirectory(path),
  ).pipe(
    Effect.map((entries) => entries.toSorted()),
    Effect.orElseSucceed((): string[] => []),
  );

/** The selection `current` holds, read without changing anything. */
export const selectionOf = (world: ReleaseWorld) =>
  readStatus(world.layout).pipe(
    Effect.provide(platformLayer),
    Effect.map(({ selection }) => selection),
  );

export const databasePathOf = (world: ReleaseWorld) =>
  ProfilePaths.use((paths) =>
    paths.locateDatabase({
      profile: PROFILE,
      runtimeRootOverride: world.runtimeRoot,
    }),
  ).pipe(Effect.provide(ProfilePaths.layer));

/** Holds the profile's instance lock as a running Node does; release it to stop the Node. */
export const holdProfile = (world: ReleaseWorld) =>
  Effect.gen(function* () {
    const paths = yield* ProfilePaths.use((profilePaths) =>
      profilePaths.resolve({
        profile: PROFILE,
        runtimeRootOverride: world.runtimeRoot,
      }),
    ).pipe(Effect.provide(ProfilePaths.layer));
    return yield* acquireProcessOwnedLock(paths.lockPath, {
      instanceId: "node-1",
      pid: process.pid,
      startedAt: "2026-10-23T00:00:00.000Z",
    });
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

/** The fake releases every release test serves. */
export const fakeReleases: ReadonlyMap<string, FakeAssets> = new Map(
  [NIGHTLY_1, NIGHTLY_2, NIGHTLY_3, NIGHTLY_4, CANARY_2].map(
    (version) => [version, fakeAssets(version)] as const,
  ),
);

/** The dist-tags the fake registry names: canary and nightly each point at their newest build. */
export const FAKE_TAGS = { canary: CANARY_2, nightly: NIGHTLY_2 };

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
