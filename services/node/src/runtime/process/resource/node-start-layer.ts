import { Effect, Layer } from "effect";

import type { NodeRuntimeError } from "../../errors/index.js";

import type { NativeProcessHostReleaseIdentity } from "./native-host/artifact/index.js";
import { KeepTerminals } from "./native-manager.js";
import { makePosixSourceCandidateLayer } from "./posix-source-candidate-layer.js";
import { ProcessResourceManager } from "./service.js";
import { makeTestRuntimeProcessResourceLayer } from "./test-runtime-layer.js";
import { makeWindowsSourceCandidateLayer } from "./windows-source-candidate-layer.js";

/** What a Node start-up decides about its process manager. */
export type ProcessResourceLayerOptions = {
  /**
   * True when a helper this Node launches outlives the Node. A service unit
   * that ends its whole cgroup with the Node ends the helper too, so an
   * installed Node leaves this off, and its Terminals end with it as before.
   */
  readonly keepTerminals?: boolean;
  readonly nativeProcessHostIdentity?: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath?: string;
  readonly runtimeRootOverride?: string;
};

type ProcessResourceLayer = Layer.Layer<
  ProcessResourceManager,
  NodeRuntimeError
>;

const productionProcessResourceLayer = (
  options: ProcessResourceLayerOptions,
): ProcessResourceLayer => {
  const identity = options.nativeProcessHostIdentity;
  const nodeExecutablePath = options.nodeExecutablePath;
  if (identity === undefined || nodeExecutablePath === undefined) {
    return ProcessResourceManager.layer;
  }
  if (identity.targetTriple === "win32-x64") {
    return makeWindowsSourceCandidateLayer({ identity, nodeExecutablePath });
  }
  return makePosixSourceCandidateLayer({ identity, nodeExecutablePath });
};

/**
 * A Node adopts the Terminals its helper kept when it starts. Where the helper
 * outlives the Node, the manager launches each Terminal under a lease: the
 * helper keeps the tree when this Node goes away and the next Node takes it
 * back.
 */
const keepingTerminals = (
  layer: ProcessResourceLayer,
  keep: boolean,
): ProcessResourceLayer =>
  layer.pipe(Layer.provide(Layer.succeed(KeepTerminals, keep)));

/** The process manager of one Node: the source candidate, or the test runtime under `runtimeRootOverride`. */
export const processResourceLayer = (
  options: ProcessResourceLayerOptions,
): Effect.Effect<ProcessResourceLayer, NodeRuntimeError> => {
  const identity = options.nativeProcessHostIdentity;
  const nodeExecutablePath = options.nodeExecutablePath;
  const runtimeRoot = options.runtimeRootOverride;
  return (
    runtimeRoot === undefined
      ? Effect.succeed(productionProcessResourceLayer(options))
      : makeTestRuntimeProcessResourceLayer({
          ...(identity === undefined ? {} : { identity }),
          ...(nodeExecutablePath === undefined ? {} : { nodeExecutablePath }),
          runtimeRoot,
        })
  ).pipe(
    Effect.map((layer) =>
      keepingTerminals(layer, options.keepTerminals === true),
    ),
  );
};
