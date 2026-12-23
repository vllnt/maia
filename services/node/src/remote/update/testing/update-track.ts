import { join } from "node:path";

import { Effect } from "effect";

import { interactionTestProfile } from "../../../testing/built-interaction.js";
import { fakeSource } from "../../../testing/release-fixture.js";
import { assertNotPaused } from "../../install/index.js";
import { platformLayer } from "../../testing/host.js";
import type { UpdaterConfig, UpdaterNode } from "../config/index.js";
import type { LivePlatform } from "../live.js";
import { runUpdate, type UpdateOperations } from "../run/index.js";
import { stateKey } from "../state/index.js";

import { fake, OLD, TARGET } from "./fake-updater.js";
import {
  arrange,
  assetOf,
  operationsOf,
  packRelease,
  releasesPath,
  stageDigest,
  swapPath,
} from "./web-fixture.js";

/** The release both Nodes run at the start, and the one the channel names later. */
export const R1 = OLD;
export const R2 = TARGET;

/** Node `a` is the Node under test, on this machine; `b` is another host's. */
export const NODE_A: UpdaterNode = {
  local: true,
  name: "a",
  profile: interactionTestProfile,
};
export const NODE_B: UpdaterNode = { host: "b", name: "b" };
export const KEY_A = stateKey(NODE_A);

/** Where a Node of the test profile started with this home keeps the updater's files: state, policy, pause flag and doorbell. */
export const updaterFolder = (home: string): string =>
  join(home, ".local", "state", "maia", "profiles", interactionTestProfile);

export const stateFileOf = (home: string): string =>
  join(updaterFolder(home), "update-state.json");

const trackConfig = (): UpdaterConfig => ({
  nodes: [NODE_A, NODE_B],
  soakMinutes: 60,
  web: { releases: releasesPath(), swap: swapPath() },
});

/**
 * Packs `R2`, puts the swap program in place with the web app of `R1` live,
 * and makes the release source that serves the bytes `serve` makes of the
 * archive. `fetched` lists what the source served.
 */
const arrangeRelease = (serve: (archive: Buffer) => Uint8Array) =>
  Effect.gen(function* () {
    const release = yield* packRelease(R2);
    yield* arrange(R1, "");
    yield* stageDigest(R2, release.digest);
    const fetched: string[] = [];
    const assets = new Map([
      [R2, new Map([[assetOf(R2), serve(release.archive)]])],
    ]);
    return {
      aim: release.aim,
      fetched,
      source: fakeSource(assets, {}, fetched),
    };
  });

/**
 * The world around a started Node: both Nodes on `R1`, the web app of `R1`
 * live, `R2` packed by the release packer and a channel that names
 * `channel.version`. `tick` is one real updater run over the Node's own
 * files, with the pause flag read as the install reads it.
 */
export const startTrack = (
  home: string,
  serve: (archive: Buffer) => Uint8Array = (archive) => archive,
) =>
  Effect.gen(function* () {
    const { aim, fetched, source } = yield* arrangeRelease(serve);
    const host = fake({ a: R1, b: R1 }, {}, R2);
    const channel = { version: R1 };
    const operations: UpdateOperations<LivePlatform> = {
      ...operationsOf(host, source),
      assertNotPaused: assertNotPaused(
        join(updaterFolder(home), "update-paused"),
      ),
      resolve: () => Effect.sync(() => channel.version),
    };
    const tick = runUpdate({
      config: trackConfig(),
      operations,
      stateFile: stateFileOf(home),
    }).pipe(Effect.provide(platformLayer));
    return { aim, channel, fetched, host, tick };
  });
