import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, FileSystem, Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  assertNotPaused,
  machinePauseFile,
  migrateUpdaterFiles,
  pauseFilesOf,
  pauseUpdates,
  resumeUpdates,
  updaterDirectoryOf,
} from "./pause.js";

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
) => Effect.runPromiseExit(Effect.provide(effect, NodeFileSystem.layer));

const flagFile = async (): Promise<string> =>
  join(await mkdtemp(join(tmpdir(), "maia-pause-")), "state", "update-paused");

describe("the update kill switch", () => {
  it("lets an update run until someone pauses", async () => {
    expect(Exit.isSuccess(await run(assertNotPaused(await flagFile())))).toBe(
      true,
    );
  });

  it("stops every stage while paused and names the reason and the way out", async () => {
    const file = await flagFile();
    await run(pauseUpdates(file, "bad canary"));
    expect(await readFile(file, "utf8")).toBe("bad canary");
    const error = await Effect.runPromise(
      Effect.provide(Effect.flip(assertNotPaused(file)), NodeFileSystem.layer),
    );
    expect(error.code).toBe("paused");
    expect(error.detail).toBe("bad canary");
    expect(error.remedy).toContain("remote resume");
  });

  it("lets updates run again after a resume, and resuming twice is fine", async () => {
    const file = await flagFile();
    await run(pauseUpdates(file, ""));
    await run(resumeUpdates(file));
    await run(resumeUpdates(file));
    expect(Exit.isSuccess(await run(assertNotPaused(file)))).toBe(true);
  });

  it("pauses an install job in a Node that points XDG_STATE_HOME at its profile", async () => {
    const home = await mkdtemp(join(tmpdir(), "maia-pause-home-"));
    const inEnvironment = <TValue, TError>(
      environment: Record<string, string>,
      effect: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
    ) =>
      Effect.runPromiseExit(
        effect.pipe(
          Effect.provide(NodeFileSystem.layer),
          Effect.provide(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: environment })),
          ),
        ),
      );
    const shell = { ["HOME"]: home, ["XDG_STATE_HOME"]: join(home, "ambient") };
    const job = { ["HOME"]: home, ["XDG_STATE_HOME"]: join(home, "profile") };
    const pause = Effect.flatMap(machinePauseFile, (file) =>
      pauseUpdates(file, "bad canary"),
    );
    const check = Effect.flatMap(machinePauseFile, assertNotPaused);
    expect(Exit.isSuccess(await inEnvironment(job, check))).toBe(true);
    await inEnvironment(shell, pause);
    expect(Exit.isFailure(await inEnvironment(job, check))).toBe(true);
    expect(
      await readFile(join(home, ".local/state/maia/update-paused"), "utf8"),
    ).toBe("bad canary");
  });
});

/** A HOME of its own and the folder a release before per-profile state kept the updater's files in. */
const homeWithShared = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const home = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "maia-updater-home-",
    });
    const shared = join(home, ".local", "state", "maia");
    yield* fileSystem.makeDirectory(shared, { mode: 0o700, recursive: true });
    yield* Effect.forEach(Object.entries(files), ([name, text]) =>
      fileSystem.writeFileString(join(shared, name), text, { mode: 0o600 }),
    );
    const inHome = <TValue, TError, TContext>(
      effect: Effect.Effect<TValue, TError, TContext>,
    ) =>
      effect.pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { ["HOME"]: home } }),
          ),
        ),
      );
    return { home, inHome, shared };
  });

const read = (path: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem
      .readFileString(path)
      .pipe(Effect.option, Effect.map(Option.getOrUndefined)),
  );

layer(NodeFileSystem.layer)("the updater files of a profile", (it) => {
  it.effect("are found without a move or a new folder", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { home, inHome, shared } = yield* homeWithShared({
        ["update-policy"]: "manual\n",
      });
      const folder = yield* inHome(updaterDirectoryOf("default"));
      yield* inHome(pauseFilesOf("default"));
      expect(folder).toBe(
        join(home, ".local", "state", "maia", "profiles", "default"),
      );
      expect(yield* fileSystem.exists(folder)).toBe(false);
      expect(yield* read(join(shared, "update-policy"))).toBe("manual\n");
    }),
  );

  it.effect(
    "move once from the shared folder, into a private folder, and leave the pause machine-wide",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { inHome, shared } = yield* homeWithShared({
          ["update-paused"]: "release freeze",
          ["update-policy"]: "manual\n",
          ["update-state.json"]: '{"nodes":{}}\n',
        });
        yield* inHome(migrateUpdaterFiles("default"));
        const folder = yield* inHome(updaterDirectoryOf("default"));
        expect((yield* fileSystem.stat(folder)).mode & 0o777).toBe(0o700);
        expect(yield* read(join(folder, "update-policy"))).toBe("manual\n");
        expect(yield* read(join(folder, "update-state.json"))).toBe(
          '{"nodes":{}}\n',
        );
        expect(yield* read(join(shared, "update-policy"))).toBeUndefined();
        expect(yield* read(join(folder, "update-paused"))).toBeUndefined();
        expect(yield* read(join(shared, "update-paused"))).toBe(
          "release freeze",
        );
        yield* inHome(migrateUpdaterFiles("nightly"));
        const other = yield* inHome(updaterDirectoryOf("nightly"));
        expect(yield* read(join(other, "update-policy"))).toBeUndefined();
      }),
  );

  it.effect(
    "stay where they are when another profile's update runs first, so a proof profile never takes the machine's policy or state",
    () =>
      Effect.gen(function* () {
        const { inHome, shared } = yield* homeWithShared({
          ["update-policy"]: "manual\n",
          ["update-state.json"]: '{"nodes":{}}\n',
        });
        yield* inHome(migrateUpdaterFiles("pb-proof"));
        const proof = yield* inHome(updaterDirectoryOf("pb-proof"));
        expect(yield* read(join(proof, "update-policy"))).toBeUndefined();
        expect(yield* read(join(proof, "update-state.json"))).toBeUndefined();
        expect(yield* read(join(shared, "update-policy"))).toBe("manual\n");
        expect(yield* read(join(shared, "update-state.json"))).toBe(
          '{"nodes":{}}\n',
        );
        yield* inHome(migrateUpdaterFiles("default"));
        const own = yield* inHome(updaterDirectoryOf("default"));
        expect(yield* read(join(own, "update-policy"))).toBe("manual\n");
        expect(yield* read(join(shared, "update-policy"))).toBeUndefined();
      }),
  );

  it.effect(
    "never move over a file the profile has of its own, which stays as it is",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { inHome, shared } = yield* homeWithShared({
          ["update-policy"]: "notify\n",
        });
        const folder = yield* inHome(updaterDirectoryOf("default"));
        yield* fileSystem.makeDirectory(folder, { recursive: true });
        yield* fileSystem.writeFileString(
          join(folder, "update-policy"),
          "automatic\n",
        );
        yield* inHome(migrateUpdaterFiles("default"));
        expect(yield* read(join(folder, "update-policy"))).toBe("automatic\n");
        expect(yield* read(join(shared, "update-policy"))).toBe("notify\n");
      }),
  );

  it.effect(
    "stay paused by the shared pause of a release before them, until a resume removes it",
    () =>
      Effect.gen(function* () {
        const { inHome, shared } = yield* homeWithShared({
          ["update-paused"]: "release freeze",
        });
        const check = inHome(
          Effect.flatMap(pauseFilesOf("nightly"), assertNotPaused),
        );
        const paused = yield* Effect.flip(check);
        expect(paused).toMatchObject({
          code: "paused",
          detail: "release freeze",
        });
        yield* resumeUpdates(join(shared, "update-paused"));
        yield* check;
      }),
  );

  it.effect("refuse a profile name that could leave the folder", () =>
    Effect.gen(function* () {
      const { inHome } = yield* homeWithShared({});
      const failure = yield* inHome(migrateUpdaterFiles("../x")).pipe(
        Effect.flip,
      );
      expect(failure).toMatchObject({
        code: "blocked",
        message: "The profile name is invalid.",
      });
    }),
  );
});
