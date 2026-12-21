import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { cli, jsonOf } from "../../../testing/release-command-cli.js";
import {
  NIGHTLY_1,
  NIGHTLY_2,
  platformLayer,
  releaseWorld,
} from "../../../testing/release-fixture.js";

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

layer(platformLayer)("maia-node release", (it) => {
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
});
