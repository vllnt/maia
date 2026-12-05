import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Duration, Effect, Fiber, FileSystem } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { RemoteInstallError } from "../../install/index.js";
import { MAC_FROM, MAC_TO, macWorld } from "../testing/mac-node.js";

import { installOnMac, rollBackOnMac } from "./operations.js";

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
            "drain",
            `launchctl bootout ${LABEL}`,
            `maia-node release update ${MAC_TO} --profile default --yes`,
            `launchctl enable ${LABEL}`,
            `launchctl bootstrap gui/501 ${mac.node.userHome}/Library/LaunchAgents/dev.maia.node.default.plist`,
          ]);
        }),
    );

    it.effect(
      "starts the Node again on its version and holds the release when release update refuses it",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld({ refuseUpdate: true });
          const failure = yield* mac
            .onMac(installOnMac(mac.node, { ...RELEASE, version: MAC_TO }))
            .pipe(Effect.flip);
          expect(failure).toMatchObject({
            code: "rolled_back",
            message: expect.stringContaining("migrates the profile's data"),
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
          expect(mac.steps.slice(3)).toEqual([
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
});
