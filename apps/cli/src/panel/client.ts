import process from "node:process";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { NODE_API_PANEL_PATH } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";

import type { CliNodeEffect, CliNodeOperations } from "../local-node/index.js";

const spawner = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

/** The program that hands a URL to the person's default browser. */
const OPENER = process.platform === "darwin" ? "open" : "xdg-open";

/**
 * Hands `url` to the default browser and reports whether the opener accepted
 * it. The opener's output goes nowhere, so nothing echoes the URL.
 */
export const openBrowser = (url: string): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(OPENER, [url], {
      detached: false,
      stderr: "ignore",
      stdin: "ignore",
      stdout: "ignore",
    });
    return Number(yield* handle.exitCode) === 0;
  }).pipe(
    Effect.scoped,
    Effect.provide(spawner),
    Effect.orElseSucceed(() => false),
  );

/** The panel page of this machine's Node: its own loopback origin, from the profile's descriptor. */
export const makePanelClient = (node: CliNodeOperations) => ({
  openBrowser,
  panelAddress: (): CliNodeEffect<string> =>
    node.runDiscoveryOperation((options) =>
      Effect.promise(() => import("@maiaos/sdk/node/effect")).pipe(
        Effect.flatMap((sdk) => sdk.connectNodeApiEffect(options)),
        Effect.map(
          ({ descriptor }) =>
            `${descriptor.endpoint.origin}${NODE_API_PANEL_PATH}`,
        ),
      ),
    ),
});

export type PanelCliDependencies = ReturnType<typeof makePanelClient>;
