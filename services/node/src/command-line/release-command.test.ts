import type * as NodeOs from "node:os";
import { join } from "node:path";

import { layer } from "@effect/vitest";
import { Effect, FileSystem, Layer, Schema, Stdio, Stream } from "effect";
import { describe, expect, it, vi } from "vitest";

import { FreeSpace, listUpdates } from "../release/index.js";
import { acquireProcessOwnedLock, ProfilePaths } from "../runtime/index.js";
import {
  CANARY_2,
  fakeAssets,
  fakeSource,
  NIGHTLY_1,
  NIGHTLY_2,
  NIGHTLY_3,
  platformLayer,
  type ReleaseWorld,
  releaseWorld,
  setVerdict,
} from "../testing/release-fixture.js";

import { type NodeCliIo, runNodeCli } from "./node-cli.js";
import { formatRelease, parseReleaseCommandLine } from "./release-command.js";

const failures = vi.hoisted(() => ({ userLookup: false }));

vi.mock("node:os", async (importOriginal) => {
  const real = await importOriginal<typeof NodeOs>();
  return {
    ...real,
    userInfo: (...arguments_: Parameters<typeof real.userInfo>) => {
      if (failures.userLookup) throw new Error("no passwd entry for this uid");
      return real.userInfo(...arguments_);
    },
  };
});

const DIGEST = "c".repeat(64);
const UPDATE_ID = "a".repeat(32);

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
      "install from an archive",
      ["release", "install", NIGHTLY_1, "--from", "/bundle/release.tar.gz"],
      {
        archive: "/bundle/release.tar.gz",
        command: "release-install",
        json: false,
        request: NIGHTLY_1,
      },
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
      "a --confirm-digest apply",
      [
        "release",
        "use",
        "previous",
        "--profile",
        "default",
        "--confirm-digest",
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
    [
      "an update preview",
      ["release", "update", "nightly", "--profile", "work"],
      {
        command: "release-update",
        confirmation: { kind: "none" },
        json: false,
        profile: "work",
        request: "nightly",
      },
    ],
    [
      "an update --yes",
      ["release", "update", "canary", "--yes", "--profile", "work", "--json"],
      {
        command: "release-update",
        confirmation: { kind: "yes" },
        json: true,
        profile: "work",
        request: "canary",
      },
    ],
    [
      "an update --confirm-digest",
      [
        "release",
        "update",
        NIGHTLY_2,
        "--profile",
        "work",
        "--confirm-digest",
        `${UPDATE_ID}:${DIGEST}`,
      ],
      {
        command: "release-update",
        confirmation: { digest: DIGEST, id: UPDATE_ID, kind: "id" },
        json: false,
        profile: "work",
        request: NIGHTLY_2,
      },
    ],
    [
      "--confirm as the earlier --confirm-digest",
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
    [
      "an update --confirm as the earlier --confirm-digest",
      [
        "release",
        "update",
        NIGHTLY_2,
        "--profile",
        "work",
        "--confirm",
        `${UPDATE_ID}:${DIGEST}`,
      ],
      {
        command: "release-update",
        confirmation: { digest: DIGEST, id: UPDATE_ID, kind: "id" },
        json: false,
        profile: "work",
        request: NIGHTLY_2,
      },
    ],
    [
      "a --dry-run preview",
      ["release", "use", "canary", "--profile", "work", "--dry-run"],
      {
        command: "release-use",
        confirmation: { kind: "none" },
        json: false,
        profile: "work",
        target: "canary",
      },
    ],
    [
      "an update --dry-run",
      ["release", "update", "canary", "--profile", "work", "--dry-run"],
      {
        command: "release-update",
        confirmation: { kind: "none" },
        json: false,
        profile: "work",
        request: "canary",
      },
    ],
    [
      "--confirm-stdin, left for standard input",
      ["release", "use", "canary", "--profile", "work", "--confirm-stdin"],
      {
        command: "release-use",
        confirmation: { kind: "none" },
        json: false,
        piped: true,
        profile: "work",
        target: "canary",
      },
    ],
    [
      "an update --confirm-stdin, left for standard input",
      ["release", "update", "canary", "--profile", "work", "--confirm-stdin"],
      {
        command: "release-update",
        confirmation: { kind: "none" },
        json: false,
        piped: true,
        profile: "work",
        request: "canary",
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
      "release install",
    ],
    [
      "--from with no archive",
      ["release", "install", NIGHTLY_1, "--from"],
      "release install",
    ],
    [
      "--from with a relative archive",
      ["release", "install", NIGHTLY_1, "--from", "release.tar.gz"],
      "absolute path",
    ],
    [
      "--from with a channel name",
      ["release", "install", "canary", "--from", "/bundle/release.tar.gz"],
      "exact version",
    ],
    [
      "--from with an extra argument",
      ["release", "install", NIGHTLY_1, "--from", "/a.tar.gz", "x"],
      "release install",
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
      "--yes and --confirm-digest together",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--yes",
        "--confirm-digest",
        DIGEST,
      ],
      "Use one of",
    ],
    [
      "a short digest",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--confirm-digest",
        "abc",
      ],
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
    [
      "--dry-run with --yes",
      ["release", "use", "nightly", "--profile", "a", "--dry-run", "--yes"],
      "Use one of '--dry-run', '--confirm-stdin', '--confirm-digest <digest>', '--yes'.",
    ],
    [
      "--confirm-stdin with --yes",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--confirm-stdin",
        "--yes",
      ],
      "Use one of",
    ],
    [
      "--confirm-stdin with --confirm-digest",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--confirm-stdin",
        "--confirm-digest",
        DIGEST,
      ],
      "Use one of",
    ],
    [
      "an update --dry-run with --confirm-stdin",
      [
        "release",
        "update",
        "nightly",
        "--profile",
        "a",
        "--dry-run",
        "--confirm-stdin",
      ],
      "Use one of '--dry-run', '--confirm-stdin', '--confirm-digest <id:digest>', '--yes'.",
    ],
    [
      "a repeated --dry-run",
      ["release", "use", "nightly", "--profile", "a", "--dry-run", "--dry-run"],
      "only once",
    ],
    [
      "--confirm and --confirm-digest together",
      [
        "release",
        "use",
        "nightly",
        "--profile",
        "a",
        "--confirm",
        DIGEST,
        "--confirm-digest",
        DIGEST,
      ],
      "only once",
    ],
    ["--json twice", ["release", "status", "--json", "--json"], "only once"],
    [
      "update with no target",
      ["release", "update", "--profile", "default"],
      "release update",
    ],
    ["update with no profile", ["release", "update", "nightly"], "--profile"],
    [
      "update with a bare digest",
      [
        "release",
        "update",
        "nightly",
        "--profile",
        "a",
        "--confirm-digest",
        DIGEST,
      ],
      "<id>:<digest>",
    ],
    [
      "update with --yes and --confirm-digest",
      [
        "release",
        "update",
        "nightly",
        "--profile",
        "a",
        "--yes",
        "--confirm-digest",
        `${UPDATE_ID}:${DIGEST}`,
      ],
      "Use one of",
    ],
    [
      "update with an unknown option",
      ["release", "update", "nightly", "--profile", "a", "--force"],
      "release update",
    ],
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
  [NIGHTLY_1, NIGHTLY_2, NIGHTLY_3, CANARY_2].map(
    (version) => [version, fakeAssets(version)] as const,
  ),
);

const roomFor = (bytes: number) =>
  Layer.succeed(
    FreeSpace,
    FreeSpace.of({ available: () => Effect.succeed(bytes) }),
  );

/** `release use <target> --confirm-stdin` for the default profile. */
const confirmUse = (target: string) => [
  "release",
  "use",
  target,
  "--profile",
  "default",
  "--confirm-stdin",
];

/** `release update nightly --json` for the default profile, with more flags. */
const updateNightly = (...extra: readonly string[]) => [
  "release",
  "update",
  "nightly",
  "--profile",
  "default",
  "--json",
  ...extra,
];

/** What a run reads besides its arguments: the free disk space and a piped standard input. */
type CliSetup = {
  readonly space?: Layer.Layer<FreeSpace>;
  readonly stdin?: string;
};

const cli = (
  world: ReleaseWorld,
  arguments_: readonly string[],
  { space = roomFor(Number.MAX_SAFE_INTEGER), stdin = "" }: CliSetup = {},
) =>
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
        space,
        fakeSource(releases, { canary: CANARY_2, nightly: NIGHTLY_2 }),
        Stdio.layerTest({
          stdin: Stream.make(new TextEncoder().encode(stdin)),
        }),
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
        const digest = /--confirm-digest ([0-9a-f]{64})/u.exec(
          preview.stdout,
        )?.[1];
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
          "--confirm-digest",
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

  it.effect(
    "updates: previews, confirms, reports a repeat and lists an unfinished one in status",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const world = yield* releaseWorld();

        const preview = yield* cli(world, [
          "release",
          "update",
          "nightly",
          "--profile",
          "default",
        ]);
        expect(preview.exitCode).toBe(0);
        expect(preview.stdout).toContain("nothing is selected yet");
        const confirmation =
          /--confirm-digest ([0-9a-f]{32}:[0-9a-f]{64})/u.exec(
            preview.stdout,
          )?.[1];
        expect(confirmation).toBeDefined();
        expect((yield* cli(world, ["release", "status"])).stdout).toContain(
          "Selected: none.",
        );

        const confirmed = yield* cli(world, [
          "release",
          "update",
          NIGHTLY_2,
          "--profile",
          "default",
          "--confirm-digest",
          confirmation ?? "",
          "--json",
        ]);
        expect(confirmed.exitCode).toBe(0);
        expect(yield* jsonOf(confirmed.stdout)).toMatchObject({
          ok: true,
          result: {
            applied: true,
            command: "release.update",
            resumed: false,
            schema: "maia.release/v1",
            state: "selected_pending_restart",
            to: NIGHTLY_2,
          },
        });
        const repeat = yield* cli(world, [
          "release",
          "update",
          NIGHTLY_2,
          "--profile",
          "default",
          "--confirm-digest",
          confirmation ?? "",
        ]);
        expect(repeat.exitCode).toBe(0);
        expect(repeat.stdout).toContain("is already selected");

        const [record] = yield* listUpdates(world.layout);
        const file = join(
          world.layout.updatesDirectory,
          `${record?.id ?? ""}.json`,
        );
        yield* fileSystem.writeFileString(
          file,
          (yield* fileSystem.readFileString(file)).replace(
            '"phase":"selected"',
            '"phase":"applying"',
          ),
        );
        const status = yield* cli(world, ["release", "status", "--json"]);
        expect(yield* jsonOf(status.stdout)).toMatchObject({
          result: { unfinished: [{ id: record?.id, to: NIGHTLY_2 }] },
        });
        expect((yield* cli(world, ["release", "status"])).stdout).toContain(
          `Unfinished update ${record?.id ?? ""} to ${NIGHTLY_2}`,
        );
      }),
  );

  it.effect(
    "--dry-run previews and --confirm-stdin applies exactly the preview piped to it",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        yield* cli(world, ["release", "install", NIGHTLY_1]);
        const use = (...extra: readonly string[]) => [
          "release",
          "use",
          NIGHTLY_1,
          "--profile",
          "default",
          "--json",
          ...extra,
        ];

        const preview = yield* cli(world, use("--dry-run"));
        expect(preview.exitCode).toBe(0);
        expect(yield* jsonOf(preview.stdout)).toMatchObject({
          result: { applied: false, command: "release.use" },
        });
        expect((yield* cli(world, ["release", "status"])).stdout).toContain(
          "Selected: none.",
        );

        const confirmed = yield* cli(world, use("--confirm-stdin"), {
          stdin: preview.stdout,
        });
        expect(confirmed.exitCode).toBe(0);
        expect(yield* jsonOf(confirmed.stdout)).toMatchObject({
          result: { applied: true, command: "release.use" },
        });
        expect((yield* cli(world, ["release", "status"])).stdout).toContain(
          `Selected: ${NIGHTLY_1} for profile default`,
        );
      }),
  );

  it.effect(
    "--confirm-stdin refuses what is not a preview, or another plan's, and changes nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        yield* cli(world, ["release", "install", NIGHTLY_1]);
        yield* cli(world, ["release", "install", NIGHTLY_2]);
        const other = yield* cli(world, [
          "release",
          "use",
          NIGHTLY_2,
          "--profile",
          "default",
          "--json",
        ]);

        const refused = yield* Effect.forEach(
          [
            "",
            "{}",
            "[1",
            other.stdout.replace("release.use", "release.update"),
          ],
          (piped) => cli(world, confirmUse(NIGHTLY_1), { stdin: piped }),
        );
        refused.forEach((result) => {
          expect(result.exitCode).toBe(64);
          expect(result.stderr).toContain("The piped preview is invalid");
          expect(result.stdout).toBe("");
        });

        const mismatched = yield* cli(world, confirmUse(NIGHTLY_1), {
          stdin: other.stdout,
        });
        expect(mismatched.exitCode).not.toBe(0);
        expect((yield* cli(world, ["release", "status"])).stdout).toContain(
          "Selected: none.",
        );
      }),
  );

  it.effect(
    "an update's --confirm-stdin applies the confirmation its piped preview printed",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        const preview = yield* cli(world, updateNightly("--dry-run"));
        expect(yield* jsonOf(preview.stdout)).toMatchObject({
          result: { command: "release.update", state: "planned" },
        });

        const confirmed = yield* cli(world, updateNightly("--confirm-stdin"), {
          stdin: preview.stdout,
        });
        expect(confirmed.exitCode).toBe(0);
        expect(yield* jsonOf(confirmed.stdout)).toMatchObject({
          result: { applied: true, command: "release.update", to: NIGHTLY_2 },
        });
      }),
  );

  it.effect(
    "says so when a repeated confirmation belongs to an update the selection has left",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        const update = (...extra: readonly string[]) =>
          cli(world, [
            "release",
            "update",
            NIGHTLY_2,
            "--profile",
            "default",
            ...extra,
          ]);
        yield* cli(world, ["release", "install", NIGHTLY_1]);
        yield* cli(world, [
          "release",
          "use",
          NIGHTLY_1,
          "--profile",
          "default",
          "--yes",
        ]);
        const preview = yield* update();
        const confirmation =
          /--confirm-digest ([0-9a-f]{32}:[0-9a-f]{64})/u.exec(
            preview.stdout,
          )?.[1] ?? "";
        yield* update("--confirm-digest", confirmation);
        yield* cli(world, [
          "release",
          "use",
          "previous",
          "--profile",
          "default",
          "--yes",
        ]);

        const repeat = yield* update("--confirm-digest", confirmation);

        expect(repeat.exitCode).toBe(0);
        expect(repeat.stdout).toContain("selection has changed since");
        expect(repeat.stdout).not.toContain("is already selected");
      }),
  );

  it.effect(
    "reports a failed user lookup in the error envelope and changes nothing",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        failures.userLookup = true;

        const result = yield* cli(world, [
          "release",
          "update",
          "nightly",
          "--profile",
          "default",
          "--json",
        ]).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              failures.userLookup = false;
            }),
          ),
        );

        expect(result.exitCode).not.toBe(0);
        expect(yield* jsonOf(result.stderr)).toMatchObject({
          error: { code: "release_failed" },
        });
        expect(result.stderr).toContain("current user");
        expect(
          (yield* cli(world, ["release", "status", "--json"])).stdout,
        ).toContain('"installed":[]');
      }),
  );

  it.effect("update exits 75 while a Node holds the profile", () =>
    Effect.gen(function* () {
      const world = yield* releaseWorld();
      yield* cli(world, ["release", "install", NIGHTLY_2]);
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
        "update",
        "nightly",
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

  it.effect("update exits 75 and installs nothing when the disk is short", () =>
    Effect.gen(function* () {
      const world = yield* releaseWorld();

      const result = yield* cli(
        world,
        ["release", "update", "nightly", "--profile", "default", "--yes"],
        { space: roomFor(1024) },
      );

      expect(result.exitCode).toBe(75);
      expect(result.stderr).toContain("free space");
      expect(
        (yield* cli(world, ["release", "status", "--json"])).stdout,
      ).toContain('"installed":[]');
    }),
  );

  it.effect("update selects a release that migrates the data and exits 0", () =>
    Effect.gen(function* () {
      const world = yield* releaseWorld();
      yield* setVerdict(world, "migrates", 4);

      const result = yield* cli(world, [
        "release",
        "update",
        "nightly",
        "--profile",
        "default",
        "--yes",
        "--json",
      ]);

      expect(result.exitCode).toBe(0);
      expect(yield* jsonOf(result.stdout)).toMatchObject({
        ok: true,
        result: { applied: true, plan: { state: { verdict: "migrates" } } },
      });
    }),
  );

  it.effect("exits 64 for a bad command line and writes nothing", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const world = yield* releaseWorld();
      const result = yield* cli(world, ["release", "use", "nightly"]);
      expect(result.exitCode).toBe(64);
      expect(result.stderr).toContain("--profile");
      expect(yield* fileSystem.readDirectory(world.layout.root)).toEqual([
        "config.toml",
      ]);
    }),
  );

  it.effect("exits 70 for a refusal and names D-202 for stable", () =>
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
          message: expect.stringContaining("D-202"),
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
    "selects a release that migrates the data and exits 0, and exits 70 naming the verdict for data the target cannot read",
    () =>
      Effect.gen(function* () {
        const world = yield* releaseWorld();
        yield* cli(world, ["release", "install", NIGHTLY_1]);
        const select = cli(world, [
          "release",
          "use",
          NIGHTLY_1,
          "--profile",
          "default",
          "--yes",
        ]);
        yield* setVerdict(world, "diverged", 4);
        const refused = yield* select;
        yield* setVerdict(world, "migrates", 4);
        const selected = yield* select;

        expect(refused.exitCode).toBe(70);
        expect(refused.stderr).toContain("diverged");
        expect(selected.exitCode).toBe(0);
      }),
  );
});

layer(platformLayer)("reporting removed versions", (it) => {
  it.effect("an install reports the version it removed, in JSON and text", () =>
    Effect.gen(function* () {
      const world = yield* releaseWorld();
      yield* cli(world, ["release", "install", NIGHTLY_1]);
      yield* cli(world, [
        "release",
        "use",
        NIGHTLY_1,
        "--yes",
        "--profile",
        "default",
      ]);
      yield* cli(world, ["release", "install", NIGHTLY_2]);

      const json = yield* cli(world, [
        "release",
        "install",
        NIGHTLY_3,
        "--json",
      ]);
      yield* cli(world, ["release", "install", NIGHTLY_2]);
      const text = yield* cli(world, ["release", "install", NIGHTLY_3]);

      expect(yield* jsonOf(json.stdout)).toMatchObject({
        result: {
          pruned: { failed: [], removed: [NIGHTLY_2] },
          version: NIGHTLY_3,
        },
      });
      expect(text.stdout).toBe(
        `${NIGHTLY_3} is already installed.\nRemoved installed versions: ${NIGHTLY_2}.\n`,
      );
    }),
  );
});

describe("the text of a clean-up", () => {
  const install = {
    alreadyInstalled: true,
    command: "release.install",
    schema: "maia.release/v1",
    version: NIGHTLY_1,
  } as const;

  it("names why nothing was removed", () => {
    const text = formatRelease({
      ...install,
      pruned: {
        failed: [],
        kept: [],
        removed: [],
        skipped: "The restore point is incomplete. Nothing was removed.",
      },
    });
    expect(text).toBe(
      `${NIGHTLY_1} is already installed; nothing was changed.\nThe restore point is incomplete. Nothing was removed.\n`,
    );
  });

  it("does not say nothing was changed above a removal that failed partway", () => {
    const text = formatRelease({
      ...install,
      pruned: {
        failed: [{ error: "Operation not permitted", version: NIGHTLY_2 }],
        kept: [],
        removed: [],
      },
    });
    expect(text).toBe(
      `${NIGHTLY_1} is already installed.\nCould not remove ${NIGHTLY_2}: Operation not permitted\n`,
    );
  });
});

describe("the text of a switch back that restores a backup", () => {
  const BACKUP = `migration-v138-${"e".repeat(32)}.sqlite`;
  const plan = {
    artifacts: { projectSha256: "a".repeat(64), tarballs: [] },
    digest: "f".repeat(64),
    from: "0.1.0-canary.2",
    interpreter: "/usr/bin/node",
    profile: "default",
    restore: { backup: BACKUP, schemaVersion: 138 },
    state: {
      fingerprint: "c".repeat(64),
      schemaVersion: 146,
      verdict: "newer",
    },
    to: "0.1.0-canary.1",
    unchanged: false,
  } as const;

  it("names the backup and its schema in the preview", () => {
    const text = formatRelease({
      applied: false,
      command: "release.use",
      plan,
      schema: "maia.release/v1",
    });
    expect(text).toContain("data         newer (schema 146)");
    expect(text).toContain(
      `restore      migration-backups/${BACKUP} (schema 138), before the switch`,
    );
  });

  it("says what the restore did before the selection", () => {
    const text = formatRelease({
      applied: true,
      command: "release.use",
      plan,
      restored: "The data was restored.",
      schema: "maia.release/v1",
    });
    expect(text).toMatch(
      /^The data was restored\.\nSelected 0\.1\.0-canary\.1/u,
    );
  });
});
