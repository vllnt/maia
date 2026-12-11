import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import { Effect, Layer } from "effect";

import { ControlChannel, Host } from "../host/index.js";

const layer = Host.layer.pipe(
  Layer.provide([
    ControlChannel.layerStdio,
    NodeChildProcessSpawner.layer,
    NodeCrypto.layerDigest,
  ]),
  Layer.provide([NodeStdio.layer, NodeFileSystem.layer, NodePath.layer]),
);

NodeRuntime.runMain(
  Effect.gen(function* () {
    const host = yield* Host;
    yield* host.serve;
  }).pipe(Effect.provide(layer)),
);
