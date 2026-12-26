import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, FileSystem, Option } from "effect";
import { describe, expect } from "vitest";

import { serviceWorld } from "../../testing/commands/index.js";
import { pauseUpdates } from "../install/index.js";
import { platformLayer } from "../testing/host.js";

import { readCheck, requestRollback } from "./control.js";
import { liveOperations } from "./live.js";
import { selectedOnMac } from "./macos/index.js";
import { runUpdate } from "./run/index.js";
import { readState, stateKey } from "./state/index.js";
import { MAC_FROM, MAC_TO, macWorld } from "./testing/mac-node.js";

/** The Linux operations, whatever machine runs the test, with a pause flag no test sets. */
const LINUX = {
  pauseFiles: [join(tmpdir(), "maia-live-unpaused", "update-paused")],
  platform: "linux",
} as const;

/** The config file the operations come from; the web step alone reads it, and these tests run no web step. */
const CONFIG_FILE = "/unused/updater.json";

const MAC_LABEL = "gui/501/dev.maia.node.default";

/** The updater's files in a folder of their own: its pause flag and state. */
const filesIn = (base: string) => ({
  pause: join(base, "updater", "update-paused"),
  state: join(base, "updater", "update-state.json"),
});

/** One run on a Mac whose `release update` fails as `options` says, and the state it leaves. */
const failedTick = (options: Parameters<typeof macWorld>[0]) =>
  Effect.gen(function* () {
    const mac = yield* macWorld(options);
    const files = filesIn(mac.node.userHome);
    const tick = runUpdate({
      config: { nodes: [mac.updaterNode] },
      operations: mac.operations(files.pause),
      stateFile: files.state,
    });
    const report = yield* tick;
    const state = yield* readState(files.state);
    return {
      mac,
      record: state.nodes[stateKey(mac.updaterNode)],
      report,
      tick,
    };
  });

layer(NodeFileSystem.layer)("the updater's runs on macOS", (it) => {
  it.effect(
    "sends a local Node on macOS to its Maia home's selection, not to the Linux install",
    () =>
      Effect.gen(function* () {
        const { request } = yield* serviceWorld();
        const node = {
          local: true,
          name: "mac",
          profile: request.profile,
          root: request.layout.root,
        } as const;
        const operations = yield* liveOperations(
          { nodes: [node] },
          CONFIG_FILE,
          {
            ...LINUX,
            platform: "darwin",
          },
        );
        const version = yield* operations
          .installedVersion(node)
          .pipe(Effect.provide(platformLayer));
        expect(version).toBe(MAC_FROM);
      }),
  );

  describe("a run", () => {
    it.effect(
      "records the macOS Node under its local identity and profile, so check and a rollback request find it",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld();
          const files = filesIn(mac.node.userHome);
          const report = yield* runUpdate({
            config: { nodes: [mac.updaterNode] },
            operations: mac.operations(files.pause),
            stateFile: files.state,
          });
          expect(report.nodes).toEqual([{ name: "mac", outcome: "updated" }]);
          const state = yield* readState(files.state);
          expect(Object.keys(state.nodes)).toEqual([
            `mac|local|${mac.node.layout.root}|default`,
          ]);
          expect(state.nodes[stateKey(mac.updaterNode)]).toMatchObject({
            version: MAC_TO,
            watch: MAC_TO,
          });
          const check = yield* readCheck(files, "default");
          expect(check.node).toBe("mac");
          yield* requestRollback(files, "mac", MAC_TO);
        }),
    );

    it.effect(
      "carries out a confirmed rollback once: release use previous between a launchd stop and start",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld();
          const files = filesIn(mac.node.userHome);
          const tick = runUpdate({
            config: { nodes: [mac.updaterNode] },
            operations: mac.operations(files.pause),
            stateFile: files.state,
          });
          yield* tick;
          yield* requestRollback(files, "mac", MAC_TO);
          mac.steps.length = 0;
          const report = yield* tick;
          expect(report.nodes).toEqual([
            {
              detail: `Rolled back ${MAC_TO} to ${MAC_FROM} on request.`,
              name: "mac",
              outcome: "held",
            },
          ]);
          expect(mac.steps).toEqual([
            `launchctl bootout ${MAC_LABEL}`,
            "maia-node release use previous --profile default --yes",
            `launchctl enable ${MAC_LABEL}`,
            `launchctl bootstrap gui/501 ${mac.node.userHome}/Library/LaunchAgents/dev.maia.node.default.plist`,
          ]);
          const state = yield* readState(files.state);
          expect(state.nodes[stateKey(mac.updaterNode)]).toMatchObject({
            failed: MAC_TO,
            version: MAC_FROM,
          });
          expect(
            state.nodes[stateKey(mac.updaterNode)]?.rollback,
          ).toBeUndefined();
          mac.steps.length = 0;
          yield* tick;
          expect(mac.steps).toEqual([]);
        }),
    );

    it.effect(
      "rolls a Node that crashes 3 times in 10 min after its update back through launchd and holds the release",
      () =>
        Effect.gen(function* () {
          const mac = yield* macWorld();
          const files = filesIn(mac.node.userHome);
          const tick = runUpdate({
            config: { nodes: [mac.updaterNode] },
            operations: mac.operations(files.pause),
            stateFile: files.state,
          });
          yield* tick;
          const fileSystem = yield* FileSystem.FileSystem;
          const { mtime } = yield* fileSystem.stat(mac.node.layout.pointer);
          const switched = Option.getOrThrow(mtime).getTime();
          mac.unclean.push(
            switched + 1000,
            switched + 61_000,
            switched + 121_000,
          );
          mac.steps.length = 0;
          const report = yield* tick;
          expect(report.nodes).toEqual([
            {
              detail: `Rolled back ${MAC_TO} to ${MAC_FROM} after 3 crashes in 10 min.`,
              name: "mac",
              outcome: "failed",
            },
          ]);
          expect(mac.steps).toEqual([
            `launchctl bootout ${MAC_LABEL}`,
            "maia-node release use previous --profile default --yes",
            `launchctl enable ${MAC_LABEL}`,
            `launchctl bootstrap gui/501 ${mac.node.userHome}/Library/LaunchAgents/dev.maia.node.default.plist`,
          ]);
          const state = yield* readState(files.state);
          expect(state.nodes[stateKey(mac.updaterNode)]?.failed).toBe(MAC_TO);
          expect(yield* mac.onMac(selectedOnMac(mac.node))).toBe(MAC_FROM);
          mac.steps.length = 0;
          yield* tick;
          expect(mac.steps).toEqual([]);
        }),
    );

    it.effect("keeps a Node that crashed twice after its update", () =>
      Effect.gen(function* () {
        const mac = yield* macWorld();
        const files = filesIn(mac.node.userHome);
        const tick = runUpdate({
          config: { nodes: [mac.updaterNode] },
          operations: mac.operations(files.pause),
          stateFile: files.state,
        });
        yield* tick;
        const fileSystem = yield* FileSystem.FileSystem;
        const { mtime } = yield* fileSystem.stat(mac.node.layout.pointer);
        const switched = Option.getOrThrow(mtime).getTime();
        mac.unclean.push(switched + 1000, switched + 61_000);
        mac.steps.length = 0;
        yield* tick;
        expect(mac.steps).toEqual([]);
      }),
    );

    it.effect("installs nothing while updates are paused", () =>
      Effect.gen(function* () {
        const mac = yield* macWorld();
        const files = filesIn(mac.node.userHome);
        yield* pauseUpdates(files.pause, "demo freeze");
        const report = yield* runUpdate({
          config: { nodes: [mac.updaterNode] },
          operations: mac.operations(files.pause),
          stateFile: files.state,
        });
        expect(report).toEqual({ nodes: [], paused: true });
        expect(mac.steps).toEqual([]);
      }),
    );

    it.effect(
      "starts the Node again and holds nothing when release update refuses the release",
      () =>
        Effect.gen(function* () {
          const { mac, record, report, tick } = yield* failedTick({
            refuseUpdate: true,
          });
          expect(mac.steps.some((step) => step.includes("--dry-run"))).toBe(
            false,
          );
          expect(report.nodes).toMatchObject([
            { name: "mac", outcome: "failed" },
          ]);
          expect(record?.held).toBeUndefined();
          expect(yield* mac.onMac(selectedOnMac(mac.node))).toBe(MAC_FROM);
          mac.steps.length = 0;
          yield* tick;
          expect(mac.steps).toEqual([]);
        }),
    );

    it.effect(
      "takes the selection back and records no rollback after an update that failed for another reason",
      () =>
        Effect.gen(function* () {
          const { mac, record, report } = yield* failedTick({
            fail: "updateAfterSwitch",
          });
          expect(report.nodes).toMatchObject([
            { name: "mac", outcome: "failed" },
          ]);
          expect(record?.failed).toBeUndefined();
          expect(mac.steps).toContain(
            "maia-node release use previous --profile default --yes",
          );
        }),
    );
  });
});
