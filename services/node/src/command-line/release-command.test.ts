import { layer } from "@effect/vitest";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { acquireProcessOwnedLock, ProfilePaths } from "../runtime/index.js";
import {
  CANARY_2,
  fakeAssets,
  fakeSource,
  NIGHTLY_1,
  NIGHTLY_2,
  platformLayer,
  type ReleaseWorld,
  releaseWorld,
  setVerdict,
} from "../testing/release-fixture.js";

import { type NodeCliIo, runNodeCli } from "./node-cli.js";
import { parseReleaseCommandLine } from "./release-command.js";

const DIGEST = "c".repeat(64);

describe("parsing release commands", () => {
  const accepted: readonly (readonly [string, readonly string[], object])[] = [
    [
      "status",
      ["release", "status"],
      { command: "release-status", json: false },
    ],
    [
      "status with json",
      ["release", "--json", "status"],
      { command: "release-status", json: true },
    ],
    [
      "install",
      ["release", "install", "nightly"],
      { command: "release-install", json: false, request: "nightly" },
    ],
    [
      "a preview",
      ["release", "use", "canary", "--profile", "work"],
      {
        command: "release-use",
        confirmation: { kind: "none" },
        json: false,
        profile: "work",
        target: "canary",
      },
    ],
    [
      "a --yes apply",
      ["release", "use", NIGHTLY_1, "--yes", "--profile", "default", "--json"],
      {
        command: "release-use",
        confirmation: { kind: "yes" },
        json: true,
        profile: "default",
        target: NIGHTLY_1,
      },
    ],
    [
      "a --confirm apply",
      [
        "release",
        "use",
        "previous",
        "--profile",
        "default",
        "--confirm",
        DIGEST,
      ],
      {
        command: "release-use",
        confirmation: { digest: DIGEST, kind: "digest" },
        json: false,
        profile: "default",
        target: "previous",
      },
    ],
  ];
  accepted.forEach(([name, arguments_, expected]) => {
    it(`reads ${name}`, () => {
      expect(parseReleaseCommandLine(arguments_)).toEqual(expected);
    });
  });

  const refused: readonly (readonly [string, readonly string[], string])[] = [
    ["no subcommand", ["release"], "Use one of"],
    ["an unknown subcommand", ["release", "prune"], "Use one of"],
    ["status with an argument", ["release", "status", "x"], "Use one of"],
    ["install with no version", ["release", "install"], "Use one of"],
    [
      "install with extra arguments",
      ["release", "install", "nightly", "x"],
      "Use one of",
    ],
    [
      "a version with a path in it",
      ["release", "install", "../x"],
      "release install",
    ],
    [
      "use with no target",
      ["release", "use", "--profile", "default"],
      "release use",
    ],
    ["use with no profile", ["release", "use", "nightly"], "--profile"],
    [
      "use with a bad profile",
      ["release", "use", "nightly", "--profile", "-x"],
      "Profile names",
    ],
    [
      "--profile with no value",
      ["release", "use", "nightly", "--profile"],
      "requires a value",
    ],
    [
      "--yes and --confirm together",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--yes",
        "--confirm",
        DIGEST,
      ],
      "not both",
    ],
    [
      "a short digest",
      ["release", "use", "nightly", "--profile", "a", "--confirm", "abc"],
      "64-character",
    ],
    [
      "a repeated profile",
      ["release", "use", "nightly", "--profile", "a", "--profile", "b"],
      "only once",
    ],
    [
      "a repeated --yes",
      ["release", "use", "nightly", "--profile", "a", "--yes", "--yes"],
      "only once",
    ],
    [
      "an unknown option",
      ["release", "use", "nightly", "--profile", "a", "--force"],
      "Unknown release option",
    ],
    ["--json twice", ["release", "status", "--json", "--json"], "only once"],
  ];
  refused.forEach(([name, arguments_, message]) => {
    it(`refuses ${name}`, () => {
      const parsed = parseReleaseCommandLine(arguments_);
      expect(typeof parsed).toBe("string");
      expect(parsed).toContain(message);
    });
  });
});

const releases = new Map(
  [NIGHTLY_1, NIGHTLY_2, CANARY_2].map(
    (version) => [version, fakeAssets(version)] as const,
  ),
);

const cli = (world: ReleaseWorld, arguments_: readonly string[]) =>
  Effect.gen(function* () {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const io: NodeCliIo = {
      stderr: (text) => void stderr.push(text),
      stdout: (text) => void stdout.push(text),
    };
    const exitCode = yield* runNodeCli(arguments_, {
      io,
      releaseHome: world.layout.root,
      releasePlatform: "darwin-arm64",
      releaseServices: Layer.mergeAll(
        platformLayer,
        fakeSource(releases, { canary: CANARY_2, nightly: NIGHTLY_2 }),
      ),
      runtimeRootOverride: world.runtimeRoot,
      version: "0.1.0-canary.2",
    }).pipe(Effect.provide(world.configuration));
    return { exitCode, stderr: stderr.join(""), stdout: stdout.join("") };
  });

const jsonOf = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

layer(platformLayer)("maia-node release", (it) => {
  it.effect("is part of the help", () =>
    Effect.gen(function* () {
      const world = yield* releaseWorld();
      const help = yield* cli(world, ["--help"]);
      expect(help.stdout).toContain("maia-node release status");
      expect(help.stdout).toContain("release");
      expect(
        yield* jsonOf((yield* cli(world, ["--json", "help"])).stdout),
      ).toMatchObject({
        result: {
          commands: expect.arrayContaining([
            expect.objectContaining({ name: "release" }),
          ]),
        },
      });
    }),
  );

  it.effect("reports an empty home and creates nothing", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* releaseWorld();
      yield* fileSystem.remove(world.layout.root, { recursive: true });

      const status = yield* cli(world, ["release", "status", "--json"]);

      expect(status.exitCode).toBe(0);
      expect(yield* jsonOf(status.stdout)).toEqual({
        ok: true,
        result: {
          command: "release.status",
          incomplete: [],
          installed: [],
          schema: "maia.release/v1",
        },
      });
      expect(yield* fileSystem.exists(world.layout.root)).toBe(false);
    }),
  );

  it.effect(
    "installs, previews, applies and reports, in human and JSON form",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();

        const installed = yield* cli(world, ["release", "install", NIGHTLY_1]);
        expect(installed.exitCode).toBe(0);
        expect(installed.stdout).toContain(`Installed ${NIGHTLY_1}`);
        const again = yield* cli(world, [
          "release",
          "install",
          NIGHTLY_1,
          "--json",
        ]);
        expect(yield* jsonOf(again.stdout)).toMatchObject({
          result: { alreadyInstalled: true, version: NIGHTLY_1 },
        });

        const preview = yield* cli(world, [
          "release",
          "use",
          "nightly",
          "--profile",
          "default",
        ]);
        expect(preview.exitCode).toBe(0);
        expect(preview.stdout).toContain("Preview, nothing was changed.");
        const digest = /--confirm ([0-9a-f]{64})/u.exec(preview.stdout)?.[1];
        expect(digest).toBeDefined();
        expect((yield* cli(world, ["release", "status"])).stdout).toContain(
          "Selected: none.",
        );

        const confirmed = yield* cli(world, [
          "release",
          "use",
          NIGHTLY_1,
          "--profile",
          "default",
          "--confirm",
          digest ?? "",
          "--json",
        ]);
        expect(confirmed.exitCode).toBe(0);
        expect(yield* jsonOf(confirmed.stdout)).toMatchObject({
          result: {
            applied: true,
            command: "release.use",
            plan: { digest, to: NIGHTLY_1 },
          },
        });

        const status = yield* cli(world, ["release", "status", "--json"]);
        expect(yield* jsonOf(status.stdout)).toMatchObject({
          result: {
            installed: [NIGHTLY_1],
            selected: { profile: "default", version: NIGHTLY_1 },
          },
        });
        expect((yield* cli(world, ["release", "status"])).stdout).toContain(
          `Selected: ${NIGHTLY_1} for profile default`,
        );
      }),
  );

  it.effect("exits 64 for a bad command line and writes nothing", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* releaseWorld();
      const result = yield* cli(world, ["release", "use", "nightly"]);
      expect(result.exitCode).toBe(64);
      expect(result.stderr).toContain("--profile");
      expect(yield* fileSystem.readDirectory(world.layout.root)).toEqual([]);
    }),
  );

  it.effect("exits 70 for a refusal and names D-132 for stable", () =>
    Effect.gen(function* () {
      const world = yield* releaseWorld();
      const stable = yield* cli(world, [
        "release",
        "install",
        "1.0.0",
        "--json",
      ]);
      expect(stable.exitCode).toBe(70);
      expect(yield* jsonOf(stable.stderr)).toMatchObject({
        error: {
          code: "release_refused",
          message: expect.stringContaining("D-132"),
          retryable: false,
        },
      });
    }),
  );

  it.effect("exits 75 while a Node holds the profile", () =>
    Effect.gen(function* () {
      const world = yield* releaseWorld();
      yield* cli(world, ["release", "install", NIGHTLY_1]);
      const paths = yield* ProfilePaths.use((profilePaths) =>
        profilePaths.resolve({
          profile: "default",
          runtimeRootOverride: world.runtimeRoot,
        }),
      ).pipe(Effect.provide(ProfilePaths.layer));
      const held = yield* acquireProcessOwnedLock(paths.lockPath, {
        instanceId: "node-1",
        pid: process.pid,
        startedAt: "2026-10-23T00:00:00.000Z",
      });

      const result = yield* cli(world, [
        "release",
        "use",
        NIGHTLY_1,
        "--profile",
        "default",
        "--yes",
        "--json",
      ]);
      yield* held.release;

      expect(result.exitCode).toBe(75);
      expect(yield* jsonOf(result.stderr)).toMatchObject({
        error: { code: "node_running", retryable: true },
      });
    }),
  );

  it.effect(
    "exits 70 and names the verdict when the target would migrate the data",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        yield* cli(world, ["release", "install", NIGHTLY_1]);
        yield* setVerdict(world, "migrates", 4);

        const result = yield* cli(world, [
          "release",
          "use",
          NIGHTLY_1,
          "--profile",
          "default",
          "--yes",
        ]);

        expect(result.exitCode).toBe(70);
        expect(result.stderr).toContain("migrates");
      }),
  );
});
