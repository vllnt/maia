import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Duration, Effect, Fiber, FileSystem, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeMigratedTestDatabaseFile } from "../../../testing/database.js";
import {
  appendNodeStarted,
  appendNodeStopping,
} from "../../../webhooks/index.js";
import { RemoteInstallError } from "../../install/index.js";
import {
  MAC_FROM,
  MAC_TO,
  macWorld,
  type MacWorldOptions,
} from "../testing/mac-node.js";

import {
  crashesOnMac,
  installOnMac,
  rollBackOnMac,
  selectedOnMac,
  uncleanStartsIn,
} from "./operations.js";

const LABEL = "gui/501/dev.maia.node.default";
const RELEASE = { idleWait: Duration.zero, restartBusy: false };

/**
 * Joins a fiber that waits on the test clock while it reads and writes real
 * files: the clock moves a second at a time, with a real millisecond between.
 */
const joinMovingTime = <TValue, TError>(fiber: Fiber.Fiber<TValue, TError>) =>
  TestClock.adjust("1 second").pipe(
    Effect.andThen(TestClock.withLive(Effect.sleep("1 millis"))),
    Effect.repeat({ until: () => fiber.pollUnsafe() !== undefined }),
    Effect.andThen(Fiber.join(fiber)),
  );

/** The launchd start of the profile's service, from its definition under `home`. */
const BOOTSTRAP = (home: string) =>
  `launchctl bootstrap gui/501 ${home}/Library/LaunchAgents/dev.maia.node.default.plist`;

layer(NodeFileSystem.layer)("the updater on macOS", (it) => {
  describe("an install", () => {
    it.effect(
      "installs while the Node runs, drains, stops it, selects the release on the stopped profile, then starts it through launchd",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld();
          const answered = yield* mac.onMac(
            installOnMac(mac.node, { ...RELEASE, version: MAC_TO }),
          );
          expect(answered).toEqual({ instanceId: `instance-${MAC_TO}` });
          expect(mac.steps).toEqual([
            `maia-node release install ${MAC_TO}`,
            `maia-node release update ${MAC_TO} --profile default --dry-run`,
            "drain",
            `launchctl bootout ${LABEL}`,
            `maia-node release update ${MAC_TO} --profile default --yes`,
            `launchctl enable ${LABEL}`,
            `launchctl bootstrap gui/501 ${mac.node.userHome}/Library/LaunchAgents/dev.maia.node.default.plist`,
          ]);
        }),
    );

    it.effect(
      "holds a release that would migrate the profile's data before it drains or stops the Node",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld({ refuseUpdate: "always" });
          const failure = yield* mac
            .onMac(installOnMac(mac.node, { ...RELEASE, version: MAC_TO }))
            .pipe(Effect.flip);
          expect(failure).toMatchObject({ code: "blocked", held: true });
          expect(failure.message).toContain(
            `${MAC_TO} would migrate the data of profile default`,
          );
          expect(failure.message).toContain(
            `keeps running ${MAC_FROM}. Nothing needs doing`,
          );
          expect(mac.steps).toEqual([
            `maia-node release install ${MAC_TO}`,
            `maia-node release update ${MAC_TO} --profile default --dry-run`,
          ]);
          expect(yield* mac.onMac(selectedOnMac(mac.node))).toBe(MAC_FROM);
        }),
    );

    it.effect(
      "starts the Node again on its version and holds the release when release update refuses it for migrating the profile's data after the preview passed",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld({ refuseUpdate: "confirmed" });
          const failure = yield* mac
            .onMac(installOnMac(mac.node, { ...RELEASE, version: MAC_TO }))
            .pipe(Effect.flip);
          expect(failure).toMatchObject({
            code: "rolled_back",
            message: expect.stringContaining("the target would migrate it"),
          });
          expect(mac.steps.slice(-3)).toEqual([
            `maia-node release update ${MAC_TO} --profile default --yes`,
            `launchctl enable ${LABEL}`,
            `launchctl bootstrap gui/501 ${mac.node.userHome}/Library/LaunchAgents/dev.maia.node.default.plist`,
          ]);
        }),
    );

    it.effect(
      "goes back with release use previous when the release never answers ready",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld({ unready: MAC_TO });
          const fiber = yield* Effect.forkChild(
            mac
              .onMac(installOnMac(mac.node, { ...RELEASE, version: MAC_TO }))
              .pipe(Effect.flip),
          );
          const failure = yield* joinMovingTime(fiber);
          expect(failure).toMatchObject({ code: "rolled_back" });
          expect(failure.message).toContain(`the Node runs ${MAC_FROM} again`);
          expect(mac.steps.slice(4)).toEqual([
            `maia-node release update ${MAC_TO} --profile default --yes`,
            `launchctl enable ${LABEL}`,
            `launchctl bootstrap gui/501 ${mac.node.userHome}/Library/LaunchAgents/dev.maia.node.default.plist`,
            `launchctl bootout ${LABEL}`,
            "maia-node release use previous --profile default --yes",
            `launchctl enable ${LABEL}`,
            `launchctl bootstrap gui/501 ${mac.node.userHome}/Library/LaunchAgents/dev.maia.node.default.plist`,
          ]);
        }),
    );

    it.effect(
      "refuses a profile without Maia's launchd service before any command",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld();
          const fileSystem = yield* FileSystem.FileSystem;
          yield* fileSystem.remove(
            join(
              mac.node.userHome,
              "Library/LaunchAgents/dev.maia.node.default.plist",
            ),
          );
          const failure = yield* mac
            .onMac(installOnMac(mac.node, { ...RELEASE, version: MAC_TO }))
            .pipe(Effect.flip);
          expect(failure).toBeInstanceOf(RemoteInstallError);
          expect(failure).toMatchObject({ code: "blocked" });
          expect(failure.message).toContain("maia-node service install");
          expect(mac.steps).toEqual([]);
        }),
    );
  });

  describe("a failed step", () => {
    const UPDATE = `maia-node release update ${MAC_TO} --profile default --yes`;
    const USE = "maia-node release use previous --profile default --yes";
    const installed = (fail: MacWorldOptions["fail"]) =>
      Effect.gen(function* () {
        const mac = yield* macWorld({ fail });
        const fiber = yield* mac
          .onMac(installOnMac(mac.node, { ...RELEASE, version: MAC_TO }))
          .pipe(Effect.flip, Effect.forkChild);
        const failure = yield* joinMovingTime(fiber);
        const selected = yield* mac.onMac(selectedOnMac(mac.node));
        return { failure, mac, selected };
      });

    it.effect(
      "stops at a release install that fails, before the Node changes",
      () =>
        Effect.gen(function* () {
          const { failure, mac, selected } = yield* installed("install");
          expect(failure.code).toBe("artifacts_invalid");
          expect(mac.steps).toEqual([`maia-node release install ${MAC_TO}`]);
          expect(selected).toBe(MAC_FROM);
        }),
    );

    it.effect("fails a stop launchd refuses without holding the release", () =>
      Effect.gen(function* () {
        const { failure, mac, selected } = yield* installed("stop");
        expect(failure.code).toBe("step_failed");
        expect(mac.steps.at(-1)).toBe(`launchctl bootout ${LABEL}`);
        expect(selected).toBe(MAC_FROM);
      }),
    );

    it.effect(
      "starts the Node again without holding the release when release update fails before it selects",
      () =>
        Effect.gen(function* () {
          const { failure, mac, selected } = yield* installed("update");
          expect(failure.code).toBe("step_failed");
          expect(mac.steps.slice(4)).toEqual([
            UPDATE,
            `launchctl enable ${LABEL}`,
            BOOTSTRAP(mac.node.userHome),
          ]);
          expect(selected).toBe(MAC_FROM);
        }),
    );

    it.effect(
      "runs release use previous before the start when release update fails after it switched",
      () =>
        Effect.gen(function* () {
          const { failure, mac, selected } =
            yield* installed("updateAfterSwitch");
          expect(failure.code).toBe("step_failed");
          expect(failure.message).toContain("unfinished");
          expect(mac.steps.slice(4)).toEqual([
            UPDATE,
            USE,
            `launchctl enable ${LABEL}`,
            BOOTSTRAP(mac.node.userHome),
          ]);
          expect(selected).toBe(MAC_FROM);
        }),
    );

    it.effect(
      "opens a repair when release use previous fails on the way back from an unready release",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld({ fail: "use", unready: MAC_TO });
          const fiber = yield* Effect.forkChild(
            mac
              .onMac(installOnMac(mac.node, { ...RELEASE, version: MAC_TO }))
              .pipe(Effect.flip),
          );
          const failure = yield* joinMovingTime(fiber);
          expect(failure).toMatchObject({ code: "step_failed" });
          expect(failure.message).toContain("the way back");
          expect(failure.remedy).toContain("release use previous");
          expect(mac.steps.slice(-3)).toEqual([
            USE,
            `launchctl enable ${LABEL}`,
            BOOTSTRAP(mac.node.userHome),
          ]);
        }),
    );
  });

  describe("a rollback", () => {
    it.effect(
      "refuses a home that names no version before, before any command",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld();
          const failure = yield* mac
            .onMac(rollBackOnMac(mac.node))
            .pipe(Effect.flip);
          expect(failure).toMatchObject({ code: "not_installed" });
          expect(failure.message).toContain(`no version before ${MAC_FROM}`);
          expect(mac.steps).toEqual([]);
        }),
    );
  });

  describe("the crash watch", () => {
    it.effect(
      "reads each start after a run that never stopped cleanly from the profile's journal file",
      () =>
        Effect.gen(function* () {
          const path = join(
            mkdtempSync(join(tmpdir(), "maia-crash-")),
            "maia.sqlite",
          );
          const database = makeMigratedTestDatabaseFile(
            path,
            "2026-12-05T10:00:00.000Z",
          );
          appendNodeStarted(database, "2026-12-05T10:00:00.000Z");
          appendNodeStarted(database, "2026-12-05T10:01:00.000Z");
          appendNodeStopping(database, {
            reason: "stop",
            recordedAt: "2026-12-05T10:02:00.000Z",
          });
          appendNodeStarted(database, "2026-12-05T10:03:00.000Z");
          appendNodeStarted(database, "2026-12-05T10:04:00.000Z");
          database.close();
          const starts = yield* uncleanStartsIn(path);
          expect(starts).toEqual([
            Date.parse("2026-12-05T10:01:00.000Z"),
            Date.parse("2026-12-05T10:04:00.000Z"),
          ]);
        }),
    );

    it.effect(
      "counts the unclean starts since the home last switched version, in seconds",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld();
          const fileSystem = yield* FileSystem.FileSystem;
          const switched = yield* fileSystem.stat(mac.node.layout.pointer);
          const at = Option.getOrThrow(switched.mtime).getTime();
          mac.unclean.push(at - 60_000, at + 5000, at + 65_000);
          const crashes = yield* mac.onMac(crashesOnMac(mac.node));
          expect(crashes).toEqual([
            Math.floor((at + 5000) / 1000),
            Math.floor((at + 65_000) / 1000),
          ]);
        }),
    );
  });

  describe("a busy Node", () => {
    it.effect(
      "hands the drain a busy restart when the update asks for it and reports the Sessions it cut",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld({ busy: 2 });
          const answered = yield* mac.onMac(
            installOnMac(mac.node, {
              ...RELEASE,
              restartBusy: true,
              version: MAC_TO,
            }),
          );
          expect(answered).toEqual({
            busySessions: 2,
            instanceId: `instance-${MAC_TO}`,
          });
          expect(mac.steps[2]).toBe("drain busy-restart");
        }),
    );

    it.effect("waits for idle with no busy restart otherwise", () =>
      Effect.gen(function* () {
        const mac = yield* macWorld({ busy: 2 });
        const answered = yield* mac.onMac(
          installOnMac(mac.node, { ...RELEASE, version: MAC_TO }),
        );
        expect(answered).toEqual({ instanceId: `instance-${MAC_TO}` });
        expect(mac.steps[2]).toBe("drain");
      }),
    );
  });
});
