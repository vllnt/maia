import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import { Effect, Layer } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { ModelProxy, ProviderKey } from "../proxy/index.js";

const layer = ModelProxy.layer.pipe(
  Layer.provide(ProviderKey.layerFile),
  Layer.provide([NodeStdio.layer, NodeFileSystem.layer, FetchHttpClient.layer]),
);

NodeRuntime.runMain(
  Effect.gen(function* () {
    const proxy = yield* ModelProxy;
    yield* proxy.serve;
  }).pipe(Effect.provide(layer)),
);
