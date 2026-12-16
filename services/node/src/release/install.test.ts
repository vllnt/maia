import { basename, dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, Exit, FileSystem, Layer, Schema } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { expect } from "vitest";

import { acquireProcessOwnedLock } from "../runtime/index.js";
import { crashingFileSystem } from "../testing/crashing-file-system.js";
import { leavingUntouched } from "../testing/database-files.js";
import {
  faultyFileSystem,
  type FileSystemFault,
} from "../testing/faulty-file-system.js";
import { flushLedger } from "../testing/flush-ledger-file-system.js";
import {
  CANARY_2,
  FAKE_PNPM_VERSION,
  FAKE_TAGS,
  type FakeAssets,
  fakeAssets,
  fakeReleases,
  fakeSource,
  NIGHTLY_1,
  NIGHTLY_2,
  platformLayer,
  type PnpmBehavior,
  type ReleaseWorld,
  releaseWorld,
  runningInstallIn,
  type SourceCalls,
  spawnerLayer,
  spawnerProbing,
  stopProcess,
} from "../testing/release-fixture.js";

import { runProcess } from "./child-process.js";
import { installRelease, installReleaseFromArchive } from "./install.js";
import { layoutOf } from "./layout.js";
import { decodeInstallRecord, decodeProject, sha256Hex } from "./records.js";
import { readInstalled } from "./store.js";

const catalog = (
  edit?: (version: string, assets: Map<string, Uint8Array>) => void,
) =>
  new Map<string, FakeAssets>(
    [NIGHTLY_1, NIGHTLY_2, CANARY_2].map((version) => {
      const assets = fakeAssets(version);
      edit?.(version, assets);
      return [version, assets] as const;
    }),
  );

const decodePackageJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      dependencies: Schema.Record(Schema.String, Schema.String),
      packageManager: Schema.optional(Schema.String),
    }),
  ),
);

const tags = { canary: CANARY_2, nightly: NIGHTLY_2 };

type Setup = {
  readonly calls?: SourceCalls;
  readonly platform?: string;
  readonly releases?: ReadonlyMap<string, FakeAssets>;
  readonly services?: Layer.Layer<ChildProcessSpawner | FileSystem.FileSystem>;
  readonly tags?: Readonly<Record<string, string>>;
};

const install = (world: ReleaseWorld, request: string, setup?: Setup) =>
  installRelease({
    layout: world.layout,
    platform: setup?.platform ?? "darwin-arm64",
    request,
  }).pipe(
    Effect.provide(
      fakeSource(
        setup?.releases ?? catalog(),
        setup?.tags ?? tags,
        setup?.calls,
      ),
    ),
    Effect.provide(setup?.services ?? platformLayer),
    Effect.provide(world.configuration),
  );

const crashingServices = (allowed: number, mode?: "clean" | "torn") => {
  const crashing = crashingFileSystem(allowed, mode);
  return {
    operations: crashing.operations,
    services: Layer.mergeAll(
      crashing.layer.pipe(Layer.provide(NodeFileSystem.layer)),
      spawnerLayer,
    ),
  };
};

const ledgerServices = (ledger: ReturnType<typeof flushLedger>) =>
  Layer.mergeAll(
    ledger.layer.pipe(Layer.provide(NodeFileSystem.layer)),
    spawnerLayer,
  );

/** The same world, with its home reached through a link in the path above it. */
const throughLink = (world: ReleaseWorld) =>
  Effect.gen(function* () {
    const alias = join(dirname(world.home), "alias");
    yield* FileSystem.FileSystem.use((fileSystem) =>
      fileSystem.symlink(dirname(world.home), alias),
    );
    return {
      ...world,
      layout: layoutOf(join(alias, basename(world.home))),
    } satisfies ReleaseWorld;
  });

const names = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.readDirectory(path),
  ).pipe(Effect.map((entries) => entries.toSorted()));

const refusalOf = <TSuccess, TError>(effect: Effect.Effect<TSuccess, TError>) =>
  Effect.flip(effect);

layer(platformLayer)("maia-node release install", (it) => {
  it.effect(
    "installs an exact nightly from verified assets with a frozen pnpm install",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld();
        const calls: SourceCalls = [];

        const result = yield* install(world, NIGHTLY_1, { calls });

        expect(result.alreadyInstalled).toBe(false);
        const directory = join(world.layout.versionsDirectory, NIGHTLY_1);
        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
        ]);
        const record = yield* fileSystem
          .readFileString(join(directory, ".maia-installed.json"))
          .pipe(Effect.flatMap(decodeInstallRecord));
        const sums =
          catalog().get(NIGHTLY_1)?.get("SHA256SUMS")?.toString() ?? "";
        record.tarballs.forEach(({ name, sha256 }) => {
          expect(sums).toContain(`${sha256}  ${name}`);
        });
        expect(record.projectSha256).toBe(
          sha256Hex(catalog().get(NIGHTLY_1)?.get("maia-install.json") ?? ""),
        );
        expect(
          yield* fileSystem.readFileString(join(directory, "pnpm-lock.yaml")),
        ).toBe(`lock for ${NIGHTLY_1}\n`);
        const project = yield* fileSystem
          .readFileString(join(directory, "package.json"))
          .pipe(Effect.flatMap(decodePackageJson));
        expect(Object.values(project.dependencies).toSorted()).toEqual(
          record.tarballs.map(({ name }) => `file:tarballs/${name}`).toSorted(),
        );
        expect(project.dependencies["@maiaos/node"]).toBe(
          `file:tarballs/maiaos-node-${NIGHTLY_1}.tgz`,
        );
        expect(
          yield* fileSystem.exists(
            join(directory, "node_modules/@maiaos/node/dist/bin/maia-node.mjs"),
          ),
        ).toBe(true);
        expect(calls.filter((call) => call.startsWith("channel"))).toEqual([]);
      }),
  );

  it.effect(
    "installs with pnpm 12 on PATH, which runs the pnpm the release's project names in packageManager",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld("pnpm-12");

        yield* install(world, NIGHTLY_1);

        const directory = join(world.layout.versionsDirectory, NIGHTLY_1);
        const project = yield* fileSystem
          .readFileString(join(directory, "package.json"))
          .pipe(Effect.flatMap(decodePackageJson));
        expect(project.packageManager).toBe(`pnpm@${FAKE_PNPM_VERSION}`);
        expect(yield* fileSystem.readFileString(world.log)).toContain(
          "args: install --frozen-lockfile",
        );
      }),
  );

  it.effect(
    "names pnpm's own error when pnpm 12 cannot fetch the release's pnpm, before it installs anything",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld("pnpm-12-offline");

        const error = yield* refusalOf(install(world, NIGHTLY_1));

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain("could not run it (exit 1)");
        expect(error.message).toContain(
          `Failed to resolve pnpm@${FAKE_PNPM_VERSION} in package mirror`,
        );
        expect(yield* names(world.layout.versionsDirectory)).toEqual([]);
        expect(yield* fileSystem.readFileString(world.log)).not.toContain(
          "args: install",
        );
      }),
  );

  it.effect(
    "refuses pnpm 12 for a release whose project names no pnpm, before pnpm installs anything",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld("pnpm-12");
        const unpinned = catalog((version, assets) => {
          fakeAssets(version, { pinned: false }).forEach((bytes, name) => {
            assets.set(name, bytes);
          });
        });

        const error = yield* refusalOf(
          install(world, NIGHTLY_1, { releases: unpinned }),
        );

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain(
          `tested with pnpm ${FAKE_PNPM_VERSION}; the pnpm on PATH reports '12.26.0'`,
        );
        expect(yield* names(world.layout.versionsDirectory)).toEqual([]);
        expect(yield* fileSystem.readFileString(world.log)).not.toContain(
          "args: install",
        );
      }),
  );

  it.effect(
    "runs pnpm frozen, without scripts or hooks, against the npm registry, in the staging directory",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld();

        yield* install(world, NIGHTLY_1);

        const log = yield* fileSystem.readFileString(world.log);
        expect(log).toMatch(
          /args: install --frozen-lockfile --ignore-scripts --ignore-pnpmfile --package-import-method=clone-or-copy --registry=https:\/\/registry\.npmjs\.org\/ --dir .*\/versions\/\.staging-[0-9a-f]+\n/u,
        );
        expect(log).toMatch(/cwd:.*\/versions\/\.staging-[0-9a-f]+\n/u);
        expect(log).toContain("env:CI=true");
        expect(log).not.toMatch(
          /env:(GH_TOKEN|NODE_OPTIONS|NODE_PATH|npm_config_)/u,
        );
      }),
  );

  it.effect(
    "gives pnpm a home and XDG folders of its own inside staging, never the user's",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld();

        yield* install(world, NIGHTLY_1);

        const log = yield* fileSystem.readFileString(world.log);
        const own = String.raw`.*/versions/\.staging-[0-9a-f]+/\.maia-pnpm`;
        [
          "HOME",
          "XDG_CACHE_HOME",
          "XDG_CONFIG_HOME",
          "XDG_DATA_HOME",
          "XDG_STATE_HOME",
        ].forEach((name) => {
          expect(log).toMatch(new RegExp(`env:${name}=${own}`, "u"));
        });
        expect(log).toMatch(
          /env:NPM_CONFIG_USERCONFIG=.*\/\.staging-[0-9a-f]+\/\.npmrc/u,
        );
        expect(log).not.toContain(`env:HOME=${world.ambientHome}\n`);
        expect(
          yield* names(join(world.layout.versionsDirectory, NIGHTLY_1)),
        ).not.toContain(".maia-pnpm");
      }),
  );

  it.effect(
    "installs the project files the release ships, byte for byte, not files this build composes",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld();
        const shipped = (yield* decodeProject(
          fakeAssets(NIGHTLY_1).get("maia-install.json")?.toString() ?? "",
        )).files;

        yield* install(world, NIGHTLY_1);

        const directory = join(world.layout.versionsDirectory, NIGHTLY_1);
        expect(
          yield* fileSystem.readFileString(join(directory, "package.json")),
        ).toBe(shipped.packageJson);
        expect(
          yield* fileSystem.readFileString(
            join(directory, "pnpm-workspace.yaml"),
          ),
        ).toBe(shipped.workspace);
        expect(
          yield* fileSystem.readFileString(join(directory, "pnpm-lock.yaml")),
        ).toBe(shipped.lockfile);
      }),
  );

  const unsupportedProjects: readonly (readonly [
    string,
    (version: string, assets: Map<string, Uint8Array>) => void,
    string,
  ])[] = [
    [
      "a release tested with another pnpm",
      (version, assets) => {
        fakeAssets(version, { pnpm: "10.0.0" }).forEach((bytes, name) => {
          assets.set(name, bytes);
        });
      },
      "pnpm 10.0.0",
    ],
    [
      "an install project of an unknown format",
      (_version, assets) => {
        const project = '{"format":"maia.release-project/v9"}\n';
        assets.set("maia-install.json", Buffer.from(project));
        assets.set(
          "SHA256SUMS",
          Buffer.from(
            [...assets]
              .filter(([name]) => name !== "SHA256SUMS")
              .map(([name, bytes]) => `${sha256Hex(bytes)}  ${name}\n`)
              .join(""),
          ),
        );
      },
      "maia.release-project/v9",
    ],
  ];
  unsupportedProjects.forEach(([name, edit, message]) => {
    it.effect(`refuses ${name}, before pnpm installs anything`, () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld();

        const error = yield* refusalOf(
          install(world, NIGHTLY_1, { releases: catalog(edit) }),
        );

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain(message);
        expect(yield* names(world.layout.versionsDirectory)).toEqual([]);
        expect(yield* fileSystem.readFileString(world.log)).not.toContain(
          "args: install",
        );
      }),
    );
  });

  it.effect(
    "flushes every file and folder of the installed tree before the rename that publishes it",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        const ledger = flushLedger();

        yield* install(world, NIGHTLY_1, { services: ledgerServices(ledger) });

        expect(ledger.published()).toBe(1);
        expect(ledger.unflushedAtPublish()).toEqual([]);
        expect(ledger.unflushed([world.layout.versionsDirectory])).toEqual([]);
      }),
  );

  const flushFaults: (readonly [string, FileSystemFault])[] = [
    ["stat", { method: "stat", path: /\/\.maia-installed\.json$/u }],
    [
      "a directory read",
      { method: "readDirectory", path: /\/\.staging-\w+$/u },
    ],
    ["an open", { method: "open", path: /\/\.maia-installed\.json$/u }],
    ["a flush", { method: "sync", path: /\/\.maia-installed\.json$/u }],
  ];
  flushFaults.forEach(([name, fault]) => {
    it.effect(
      `does not publish a tree it could not flush: ${name} fails while it flushes`,
      () =>
        Effect.gen(function* () {
          const world = yield* releaseWorld();
          const ledger = flushLedger();

          const error = yield* refusalOf(
            install(world, NIGHTLY_1, {
              services: Layer.mergeAll(
                faultyFileSystem(fault).pipe(
                  Layer.provide(ledger.layer),
                  Layer.provide(NodeFileSystem.layer),
                ),
                spawnerLayer,
              ),
            }),
          );

          expect(error).toMatchObject({ code: "release_failed" });
          expect(error.message).toContain("flush the installed tree");
          expect(ledger.published()).toBe(0);
          expect(yield* names(world.layout.versionsDirectory)).toEqual([]);
        }),
    );
  });

  it.effect(
    "flushes the parent of every folder it creates, up to the first one that existed",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        const ledger = flushLedger();
        const root = join(world.home, "outer", "inner");

        yield* install({ ...world, layout: layoutOf(root) }, NIGHTLY_1, {
          services: ledgerServices(ledger),
        });

        expect(
          ledger.unflushed([world.home, join(world.home, "outer"), root]),
        ).toEqual([]);
      }),
  );

  it.effect("resolves a channel to the exact version its tag names now", () =>
    Effect.gen(function* () {
      const world = yield* releaseWorld();
      const calls: SourceCalls = [];

      const result = yield* install(world, "nightly", { calls });

      expect(result.record.version).toBe(NIGHTLY_2);
      expect(calls[0]).toBe("channel nightly");
      expect((yield* install(world, "canary")).record.version).toBe(CANARY_2);
      expect(yield* names(world.layout.versionsDirectory)).toEqual([
        CANARY_2,
        NIGHTLY_2,
      ]);
    }),
  );

  it.effect("keeps a second version beside the first without touching it", () =>
    Effect.gen(function* () {
      const world = yield* releaseWorld();
      yield* install(world, NIGHTLY_1);

      yield* leavingUntouched(
        join(world.layout.versionsDirectory, NIGHTLY_1),
        install(world, NIGHTLY_2).pipe(Effect.asVoid),
      );

      expect(yield* names(world.layout.versionsDirectory)).toEqual([
        NIGHTLY_1,
        NIGHTLY_2,
      ]);
    }),
  );

  it.effect(
    "installing an installed version again changes nothing and fetches nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        yield* install(world, NIGHTLY_1);
        const calls: SourceCalls = [];

        const again = yield* leavingUntouched(
          join(world.layout.versionsDirectory, NIGHTLY_1),
          install(world, NIGHTLY_1, { calls }),
        );

        expect(again.alreadyInstalled).toBe(true);
        expect(calls).toEqual([]);
      }),
  );

  const unsupported = [
    ["a stable version", "1.0.0"],
    ["next", "next"],
    ["stable", "stable"],
    ["a release candidate", "0.1.0-rc.1"],
    ["latest", "latest"],
    ["a path", "../../etc"],
  ] as const;
  unsupported.forEach(([name, request]) => {
    it.effect(`refuses ${name} before it touches the network or the disk`, () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        const calls: SourceCalls = [];

        const error = yield* leavingUntouched(
          world.home,
          refusalOf(install(world, request, { calls })),
        );

        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain("nightly");
        expect(calls).toEqual([]);
      }),
    );
  });

  it.effect(
    "refuses a channel whose tag names a build of another channel",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        const error = yield* refusalOf(
          install(world, "nightly", { tags: { nightly: CANARY_2 } }),
        );
        expect(error).toMatchObject({ code: "release_refused" });
        expect(
          yield* names(world.layout.versionsDirectory).pipe(
            Effect.orElseSucceed((): string[] => []),
          ),
        ).toEqual([]);
      }),
  );

  ["linux-arm64", "win32-x64"].forEach((platform) => {
    it.effect(`refuses ${platform} before it does anything`, () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        const calls: SourceCalls = [];
        const error = yield* refusalOf(
          install(world, NIGHTLY_1, { calls, platform }),
        );
        expect(error.message).toContain("darwin-arm64 and linux-x64");
        expect(calls).toEqual([]);
      }),
    );
  });

  it.effect("installs on linux-x64", () =>
    Effect.gen(function* () {
      const world = yield* releaseWorld();
      const result = yield* install(world, NIGHTLY_1, {
        platform: "linux-x64",
      });
      expect(result.alreadyInstalled).toBe(false);
      expect(yield* names(world.layout.versionsDirectory)).toEqual([NIGHTLY_1]);
    }),
  );

  const tampered: readonly (readonly [
    string,
    (version: string, assets: Map<string, Uint8Array>) => void,
  ])[] = [
    [
      "a tarball that differs from its digest",
      (version, assets) =>
        assets.set(`maiaos-node-${version}.tgz`, Buffer.from("tampered")),
    ],
    [
      "an install project that differs from its digest",
      (_version, assets) =>
        assets.set("maia-install.json", Buffer.from("tampered\n")),
    ],
    [
      "a list with a missing package",
      (version, assets) =>
        assets.set(
          "SHA256SUMS",
          Buffer.from(`${sha256Hex("x")}  maiaos-cli-${version}.tgz\n`),
        ),
    ],
  ];
  tampered.forEach(([name, edit]) => {
    it.effect(`refuses ${name} and installs nothing`, () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld();

        const error = yield* refusalOf(
          install(world, NIGHTLY_1, { releases: catalog(edit) }),
        );

        expect(error).toMatchObject({ code: "release_refused" });
        expect(yield* names(world.layout.versionsDirectory)).toEqual([]);
        expect(yield* fileSystem.readFileString(world.log)).toBe("");
      }),
    );
  });

  const failures: readonly (readonly [string, PnpmBehavior, string])[] = [
    [
      "pnpm failing on the frozen lockfile",
      "fail",
      "pnpm could not install the frozen tree",
    ],
    ["a hard-linked process host", "hard-link-helper", "hard-linked"],
    [
      "a hard-linked linux process host",
      "hard-link-linux-helper",
      "hard-linked",
    ],
    ["a Node that resolves outside its tree", "link-outside", "outside"],
    [
      "a Node bundle that resolves outside its tree",
      "link-main-outside",
      "outside",
    ],
    ["a Node package without its main bundle", "no-main-bundle", "missing"],
  ];
  failures.forEach(([name, behavior, message]) => {
    it.effect(`discards the staging directory after ${name}`, () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld(behavior);

        const error = yield* refusalOf(install(world, NIGHTLY_1));

        expect(error.message).toContain(message);
        expect(yield* names(world.layout.versionsDirectory)).toEqual([]);
      }),
    );
  });

  it.effect(
    "refuses a listed package the install project does not install",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        const releases = catalog((version, assets) => {
          const name = `maiaos-unknown-package-${version}.tgz`;
          const bytes = Buffer.from("unknown");
          const sums = assets.get("SHA256SUMS")?.toString() ?? "";
          assets.set(name, bytes);
          assets.set(
            "SHA256SUMS",
            Buffer.from(`${sums}${sha256Hex(bytes)}  ${name}\n`),
          );
        });

        const error = yield* refusalOf(install(world, NIGHTLY_1, { releases }));

        expect(error.message).toContain("a package or program is missing");
        expect(yield* names(world.layout.versionsDirectory)).toEqual([]);
      }),
  );

  const unsafe = [
    ["the home", (world: ReleaseWorld) => world.layout.root],
    ["versions/", (world: ReleaseWorld) => world.layout.versionsDirectory],
    ["locks/", (world: ReleaseWorld) => world.layout.locksDirectory],
  ] as const;
  unsafe.forEach(([name, locate]) => {
    it.effect(
      `refuses a symbolic link as ${name} and writes through nothing`,
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const world = yield* releaseWorld();
          const outside = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "outside-",
          });
          const calls: SourceCalls = [];
          const link = locate(world);
          if (name === "the home") {
            yield* fileSystem.remove(world.layout.root, { recursive: true });
          } else {
            yield* install(world, NIGHTLY_1);
            yield* fileSystem.remove(link, { recursive: true });
          }
          yield* fileSystem.symlink(outside, link);

          const error = yield* refusalOf(install(world, NIGHTLY_2, { calls }));

          expect(error).toMatchObject({ code: "release_refused" });
          expect(error.message).toContain("symbolic link");
          expect(yield* names(outside)).toEqual([]);
          expect(calls).toEqual([]);
        }),
    );
  });

  it.effect("refuses a home that other users can enter", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* releaseWorld();
      yield* fileSystem.chmod(world.layout.root, 0o755);

      const error = yield* refusalOf(install(world, NIGHTLY_1));

      expect(error.message).toContain("private");
      expect(yield* names(world.layout.root)).toEqual(["config.toml"]);
    }),
  );

  it.effect("refuses a version directory that is a symbolic link", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* releaseWorld();
      const outside = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "outside-",
      });
      yield* install(world, NIGHTLY_2);
      yield* fileSystem.symlink(
        outside,
        join(world.layout.versionsDirectory, NIGHTLY_1),
      );

      const error = yield* refusalOf(install(world, NIGHTLY_1));

      expect(error.message).toContain("symbolic link");
      expect(yield* names(outside)).toEqual([]);
    }),
  );

  {
    const staging = (world: ReleaseWorld) =>
      join(world.layout.versionsDirectory, ".staging-abc");
    const prepareHome = (world: ReleaseWorld) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.makeDirectory(world.layout.versionsDirectory, {
          mode: 0o700,
        });
        yield* fileSystem.makeDirectory(world.layout.locksDirectory, {
          mode: 0o700,
        });
      });

    it.effect("removes an empty staging directory a crash left", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld();
        yield* prepareHome(world);
        yield* fileSystem.makeDirectory(staging(world));

        yield* install(world, NIGHTLY_1);

        expect(yield* names(world.layout.versionsDirectory)).toEqual([
          NIGHTLY_1,
        ]);
      }),
    );

    it.effect(
      "removes an abandoned staging directory that holds this build's journal",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const world = yield* releaseWorld();
          yield* prepareHome(world);
          yield* fileSystem.makeDirectory(
            join(staging(world), "node_modules"),
            { recursive: true },
          );
          yield* fileSystem.writeFileString(
            join(staging(world), ".maia-journal.json"),
            `${JSON.stringify({ format: "maia.release-journal/v1", version: NIGHTLY_1 })}\n`,
          );

          yield* install(world, NIGHTLY_1);

          expect(yield* names(world.layout.versionsDirectory)).toEqual([
            NIGHTLY_1,
          ]);
        }),
    );

    it.effect(
      "keeps a staging directory while a process of the earlier install still runs",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const world = yield* releaseWorld();
          yield* prepareHome(world);
          yield* fileSystem.makeDirectory(staging(world));
          yield* fileSystem.writeFileString(
            join(staging(world), ".maia-journal.json"),
            `${JSON.stringify({ format: "maia.release-journal/v1", version: NIGHTLY_1 })}\n`,
          );
          const earlier = yield* runningInstallIn(
            yield* fileSystem.realPath(staging(world)),
          );

          const error = yield* refusalOf(install(world, NIGHTLY_1));

          expect(error).toMatchObject({
            code: "release_refused",
            retryable: true,
          });
          expect(yield* names(staging(world))).toEqual([".maia-journal.json"]);
          expect(yield* fileSystem.readFileString(world.log)).toBe("");
          yield* stopProcess(earlier);
          yield* install(world, NIGHTLY_1);
          expect(yield* names(world.layout.versionsDirectory)).toEqual([
            NIGHTLY_1,
          ]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "keeps a staging directory while a process runs in it, when the home is reached through a link",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const world = yield* releaseWorld();
          yield* prepareHome(world);
          yield* fileSystem.makeDirectory(staging(world));
          yield* fileSystem.writeFileString(
            join(staging(world), ".maia-journal.json"),
            `${JSON.stringify({ format: "maia.release-journal/v1", version: NIGHTLY_1 })}\n`,
          );
          yield* runningInstallIn(yield* fileSystem.realPath(staging(world)));

          const error = yield* refusalOf(
            install(yield* throughLink(world), NIGHTLY_1),
          );

          expect(error).toMatchObject({
            code: "release_refused",
            retryable: true,
          });
          expect(yield* names(staging(world))).toEqual([".maia-journal.json"]);
          expect(yield* fileSystem.readFileString(world.log)).toBe("");
        }).pipe(Effect.scoped),
    );

    it.effect(
      "removes the staging directory it checked, even when a link above the home is retargeted meanwhile",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const world = yield* releaseWorld();
          const other = yield* releaseWorld();
          const leftover = (found: ReleaseWorld) =>
            Effect.gen(function* () {
              yield* prepareHome(found);
              yield* fileSystem.makeDirectory(staging(found));
              yield* fileSystem.writeFileString(
                join(staging(found), ".maia-journal.json"),
                `${JSON.stringify({ format: "maia.release-journal/v1", version: NIGHTLY_1 })}\n`,
              );
            });
          yield* leftover(world);
          yield* leftover(other);
          const linked = yield* throughLink(world);
          const alias = dirname(linked.layout.root);
          const retarget = fileSystem
            .remove(alias)
            .pipe(
              Effect.andThen(fileSystem.symlink(dirname(other.home), alias)),
            );

          yield* install(linked, NIGHTLY_1, {
            services: Layer.mergeAll(
              NodeFileSystem.layer,
              spawnerProbing(retarget),
            ),
          });

          expect(yield* names(world.layout.versionsDirectory)).toEqual([
            NIGHTLY_1,
          ]);
          expect(yield* names(other.layout.versionsDirectory)).toEqual([
            ".staging-abc",
          ]);
        }),
    );

    it.effect(
      "names the real path of the staging directory to pnpm, whichever way the home is reached",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const world = yield* releaseWorld();

          yield* install(yield* throughLink(world), NIGHTLY_1);

          const home = yield* fileSystem.realPath(world.home);
          expect(yield* fileSystem.readFileString(world.log)).toContain(
            ` --dir ${home}/versions/.staging-`,
          );
        }),
    );

    const tornJournal = '{"format":"maia.release-journal/v1","vers';

    it.effect(
      "removes a staging directory that holds only the torn temporary of a journal",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const world = yield* releaseWorld();
          yield* prepareHome(world);
          yield* fileSystem.makeDirectory(staging(world));
          yield* fileSystem.writeFileString(
            join(staging(world), ".maia-journal.json.new-1f"),
            tornJournal,
          );

          yield* install(world, NIGHTLY_1);

          expect(yield* names(world.layout.versionsDirectory)).toEqual([
            NIGHTLY_1,
          ]);
        }),
    );

    it.effect(
      "keeps a staging directory that holds a torn journal temporary beside a file it did not write",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const world = yield* releaseWorld();
          yield* prepareHome(world);
          yield* fileSystem.makeDirectory(staging(world));
          yield* fileSystem.writeFileString(
            join(staging(world), ".maia-journal.json.new-1f"),
            tornJournal,
          );
          yield* fileSystem.writeFileString(
            join(staging(world), "mine.txt"),
            "keep",
          );

          const error = yield* refusalOf(install(world, NIGHTLY_1));

          expect(error.message).toContain("not a staging directory");
          expect(yield* names(staging(world))).toEqual([
            ".maia-journal.json.new-1f",
            "mine.txt",
          ]);
        }),
    );

    [
      ".maia-journal.json.new-deadbeef",
      ".maia-journal.json.new-00000001",
    ].forEach((stranger) => {
      it.effect(
        `keeps a staging directory that holds ${stranger}, a name the installer never makes`,
        () =>
          Effect.gen(function* () {
            const fileSystem = yield* FileSystem.FileSystem;
            const world = yield* releaseWorld();
            yield* prepareHome(world);
            yield* fileSystem.makeDirectory(staging(world));
            yield* fileSystem.writeFileString(
              join(staging(world), stranger),
              tornJournal,
            );

            const error = yield* refusalOf(install(world, NIGHTLY_1));

            expect(error.message).toContain("not a staging directory");
            expect(yield* names(staging(world))).toEqual([stranger]);
          }),
      );
    });

    const strangers: readonly (readonly [
      string,
      string | undefined,
      string,
    ])[] = [
      [
        "a journal of an unknown format",
        '{"format":"maia.release-journal/v9"}\n',
        "maia.release-journal/v9",
      ],
      ["no journal", undefined, "not a staging directory"],
    ];
    strangers.forEach(([name, journal, message]) => {
      it.effect(`stops at a staging directory with ${name} and keeps it`, () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const world = yield* releaseWorld();
          yield* prepareHome(world);
          yield* fileSystem.makeDirectory(staging(world));
          yield* fileSystem.writeFileString(
            join(staging(world), "mine.txt"),
            "keep",
          );
          if (journal !== undefined) {
            yield* fileSystem.writeFileString(
              join(staging(world), ".maia-journal.json"),
              journal,
            );
          }

          const error = yield* refusalOf(install(world, NIGHTLY_1));

          expect(error.message).toContain(message);
          expect(
            yield* fileSystem.readFileString(join(staging(world), "mine.txt")),
          ).toBe("keep");
          expect(yield* names(world.layout.versionsDirectory)).toEqual([
            ".staging-abc",
          ]);
        }),
      );
    });

    it.effect("never follows a staging directory that is a symbolic link", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld();
        yield* prepareHome(world);
        const outside = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "outside-",
        });
        yield* fileSystem.writeFileString(join(outside, "precious"), "data");
        yield* fileSystem.symlink(outside, staging(world));

        const error = yield* refusalOf(install(world, NIGHTLY_1));

        expect(error.message).toContain("symbolic link");
        expect(
          yield* fileSystem.readFileString(join(outside, "precious")),
        ).toBe("data");
      }),
    );

    const foreign: readonly (readonly [string, string | undefined, string])[] =
      [
        ["no install record", undefined, "no install record"],
        [
          "a record of an unknown format",
          '{"format":"maia.release-install/v9"}\n',
          "maia.release-install/v9",
        ],
        [
          "a record for another version",
          JSON.stringify({
            format: "maia.release-install/v1",
            projectSha256: "a".repeat(64),
            tarballs: [],
            version: NIGHTLY_2,
          }),
          "another version",
        ],
      ];
    foreign.forEach(([name, record, message]) => {
      it.effect(`refuses a version directory with ${name}, and leaves it`, () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const world = yield* releaseWorld();
          yield* prepareHome(world);
          const directory = join(world.layout.versionsDirectory, NIGHTLY_1);
          yield* fileSystem.makeDirectory(directory);
          if (record !== undefined) {
            yield* fileSystem.writeFileString(
              join(directory, ".maia-installed.json"),
              record,
            );
          }

          const error = yield* leavingUntouched(
            world.layout.versionsDirectory,
            refusalOf(install(world, NIGHTLY_1)),
          );

          expect(error.message).toContain(message);
        }),
      );
    });

    it.effect("takes over an install lock a dead process held", () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        yield* prepareHome(world);
        yield* acquireProcessOwnedLock(world.layout.installLock, {
          instanceId: "dead-1",
          pid: 2_147_483_646,
          startedAt: "2026-10-23T00:00:00.000Z",
        });

        const result = yield* install(world, NIGHTLY_1);

        expect(result.alreadyInstalled).toBe(false);
        expect(yield* names(world.layout.locksDirectory)).toEqual([]);
      }),
    );

    it.effect(
      "gives a retryable refusal while another command holds the install lock, and changes nothing",
      () =>
        Effect.gen(function* () {
          const world = yield* releaseWorld();
          yield* prepareHome(world);
          const held = yield* acquireProcessOwnedLock(
            world.layout.installLock,
            {
              instanceId: "live-1",
              pid: process.pid,
              startedAt: "2026-10-23T00:00:00.000Z",
            },
          );
          const calls: SourceCalls = [];

          const error = yield* refusalOf(install(world, NIGHTLY_1, { calls }));
          yield* held.release;

          expect(error).toMatchObject({
            code: "release_refused",
            retryable: true,
          });
          expect(calls).toEqual([]);
          expect(yield* names(world.layout.versionsDirectory)).toEqual([]);
        }),
    );

    it.effect(
      "lets one of several concurrent installs of a version win and leaves a whole tree",
      () =>
        Effect.gen(function* () {
          const world = yield* releaseWorld();
          yield* prepareHome(world);

          const exits = yield* Effect.all(
            [1, 2, 3].map(() => Effect.exit(install(world, NIGHTLY_1))),
            { concurrency: "unbounded" },
          );

          expect(exits.some((exit) => Exit.isSuccess(exit))).toBe(true);
          exits.forEach((exit) => {
            if (Exit.isFailure(exit))
              expect(JSON.stringify(exit.cause)).toContain("retryable");
          });
          expect(yield* names(world.layout.versionsDirectory)).toEqual([
            NIGHTLY_1,
          ]);
          const record = yield* readInstalled(world.layout, NIGHTLY_1);
          expect(record?.version).toBe(NIGHTLY_1);
        }),
    );
  }

  (["clean", "torn"] as const).forEach((mode) => {
    it.effect(
      `a crash at any step${mode === "torn" ? ", with the write in flight torn," : ""} leaves a whole version or none, and a retry completes it`,
      () =>
        Effect.gen(function* () {
          const counting = crashingServices(Number.POSITIVE_INFINITY, mode);
          yield* install(yield* releaseWorld(), NIGHTLY_1, {
            services: counting.services,
          });
          const steps = counting.operations();
          expect(steps).toBeGreaterThan(8);

          yield* Effect.forEach(
            Array.from({ length: steps }, (_, allowed) => allowed),
            (allowed) =>
              Effect.gen(function* () {
                const world = yield* releaseWorld();
                const crashing = crashingServices(allowed, mode);
                const exit = yield* Effect.exit(
                  install(world, NIGHTLY_1, { services: crashing.services }),
                );
                expect(Exit.isFailure(exit)).toBe(true);

                const present = yield* names(
                  world.layout.versionsDirectory,
                ).pipe(Effect.orElseSucceed((): string[] => []));
                if (present.includes(NIGHTLY_1)) {
                  expect(
                    (yield* readInstalled(world.layout, NIGHTLY_1))?.version,
                  ).toBe(NIGHTLY_1);
                }

                yield* install(world, NIGHTLY_1);
                expect(yield* names(world.layout.versionsDirectory)).toEqual([
                  NIGHTLY_1,
                ]);
                expect(
                  (yield* readInstalled(world.layout, NIGHTLY_1))?.version,
                ).toBe(NIGHTLY_1);
              }),
            { discard: true },
          );
        }),
      { timeout: 60_000 },
    );
  });
});

const installed = (world: ReleaseWorld, version: string) =>
  installRelease({
    layout: world.layout,
    platform: "darwin-arm64",
    request: version,
  }).pipe(
    Effect.provide(fakeSource(fakeReleases, FAKE_TAGS)),
    Effect.provide(world.configuration),
  );

/** A tree `release install` built, packed the way the Desktop build packs it. */
const archiveOf = (world: ReleaseWorld, version: string, edit?: string) =>
  Effect.gen(function* () {
    yield* installed(world, version);
    const tree = join(world.layout.versionsDirectory, version);
    if (edit !== undefined) {
      yield* FileSystem.FileSystem.use((fileSystem) =>
        fileSystem.writeFileString(join(tree, edit), "changed\n"),
      );
    }
    const archive = join(world.ambientHome, `${version}.tar.gz`);
    const packed = yield* runProcess(
      "tar",
      ChildProcess.make(
        "/usr/bin/tar",
        ["-c", "-z", "-f", archive, "-C", tree, "."],
        {
          env: {},
          extendEnv: false,
          stderr: "pipe",
          stdin: "ignore",
          stdout: "pipe",
        },
      ),
      "1 minute",
    );
    expect(packed.exitCode).toBe(0);
    return archive;
  });

const fromArchive = (world: ReleaseWorld, archive: string, version: string) =>
  installReleaseFromArchive({
    archive,
    layout: world.layout,
    platform: "darwin-arm64",
    version,
  }).pipe(Effect.provide(world.configuration));

layer(platformLayer)("maia-node release install --from", (it) => {
  it.effect(
    "installs the archived tree with its record, runs no pnpm and reports a second run as installed",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const archive = yield* archiveOf(yield* releaseWorld(), NIGHTLY_1);
        const world = yield* releaseWorld();

        const first = yield* fromArchive(world, archive, NIGHTLY_1);
        const second = yield* fromArchive(world, archive, NIGHTLY_1);

        expect(first.alreadyInstalled).toBe(false);
        expect(first.record.version).toBe(NIGHTLY_1);
        expect(second).toEqual({
          alreadyInstalled: true,
          pruned: {
            kept: [],
            removed: [],
            skipped: "No version is selected. Nothing was removed.",
          },
          record: first.record,
        });
        expect(yield* readInstalled(world.layout, NIGHTLY_1)).toEqual(
          first.record,
        );
        expect(
          yield* fileSystem.readDirectory(world.layout.versionsDirectory),
        ).toEqual([NIGHTLY_1]);
        expect(yield* fileSystem.readFileString(world.log)).toBe("");
      }),
  );

  it.effect(
    "refuses an archive of another version, a changed tarball or a relative path, and leaves no version",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const other = yield* archiveOf(yield* releaseWorld(), NIGHTLY_2);
        const tampered = yield* archiveOf(
          yield* releaseWorld(),
          NIGHTLY_1,
          `tarballs/maiaos-node-${NIGHTLY_1}.tgz`,
        );
        const world = yield* releaseWorld();

        const wrongVersion = yield* Effect.flip(
          fromArchive(world, other, NIGHTLY_1),
        );
        const changed = yield* Effect.flip(
          fromArchive(world, tampered, NIGHTLY_1),
        );
        const relative = yield* Effect.flip(
          fromArchive(world, "release.tar.gz", NIGHTLY_1),
        );

        expect(wrongVersion.message).toContain(`holds release ${NIGHTLY_2}`);
        expect(changed.message).toContain("does not match its digest");
        expect(relative.message).toContain("absolute path");
        expect(
          yield* fileSystem.readDirectory(world.layout.versionsDirectory),
        ).toEqual([]);
      }),
  );
});
