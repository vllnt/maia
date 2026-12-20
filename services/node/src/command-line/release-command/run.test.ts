import { layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import { acquireProcessOwnedLock, ProfilePaths } from "../../runtime/index.js";
import { cli, jsonOf } from "../../testing/release-command-cli.js";
import {
  NIGHTLY_1,
  NIGHTLY_2,
  NIGHTLY_3,
  platformLayer,
  releaseWorld,
  setVerdict,
} from "../../testing/release-fixture.js";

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
