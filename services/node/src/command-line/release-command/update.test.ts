import type * as NodeOs from "node:os";
import { join } from "node:path";

import { layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect, vi } from "vitest";

import { listUpdates } from "../../release/index.js";
import { acquireProcessOwnedLock, ProfilePaths } from "../../runtime/index.js";
import { cli, jsonOf, roomFor } from "../../testing/release-command-cli.js";
import {
  NIGHTLY_1,
  NIGHTLY_2,
  platformLayer,
  releaseWorld,
  setVerdict,
} from "../../testing/release-fixture.js";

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

layer(platformLayer)("maia-node release", (it) => {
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
});
