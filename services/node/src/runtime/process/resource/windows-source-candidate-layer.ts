import { Effect, Layer } from "effect";

import { makeNodeRuntimeError, type NodeRuntimeError } from "../../errors.js";

import type { NativeProcessHostArtifactExpectation } from "./native-host-artifact.js";
import { openNativeProcessHostArtifact } from "./native-host-artifact.js";
import type { NativeProcessHostReleaseIdentity } from "./native-host-release-identity.js";
import { ProcessResourceManager } from "./service.js";
import { makeWindowsNativeProcessHostBootstrap } from "./windows-native-host-bootstrap.js";

export type WindowsSourceCandidateInput = {
  readonly identity: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath: string;
};

const unsupportedSourceCandidate = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The win32-x64 process-resource source candidate is unavailable.",
  );

const requireWindowsX64 = (
  identity: NativeProcessHostReleaseIdentity,
): Effect.Effect<void, NodeRuntimeError> =>
  process.platform === "win32" &&
  process.arch === "x64" &&
  identity.targetTriple === "win32-x64"
    ? Effect.void
    : Effect.fail(unsupportedSourceCandidate());

const artifactExpectation = (
  input: WindowsSourceCandidateInput,
): NativeProcessHostArtifactExpectation => ({
  basename: input.identity.basename,
  nodeExecutablePath: input.nodeExecutablePath,
  protocolVersion: input.identity.protocolVersion,
  sha256: input.identity.sha256,
  targetTriple: input.identity.targetTriple,
});

/**
 * Source-candidate composition for the exact Windows Job Object host. Layer
 * acquisition verifies the adjacent helper before exposing manager authority.
 */
export const makeWindowsSourceCandidateLayer = (
  input: WindowsSourceCandidateInput,
): Layer.Layer<ProcessResourceManager, NodeRuntimeError> => {
  const artifact = artifactExpectation(input);
  return Layer.unwrap(
    Effect.gen(function* () {
      yield* requireWindowsX64(input.identity);
      yield* Effect.scoped(openNativeProcessHostArtifact(artifact));
      return ProcessResourceManager.configuredNativeLayer({
        artifact,
        bootstrap: makeWindowsNativeProcessHostBootstrap(),
      });
    }),
  );
};
