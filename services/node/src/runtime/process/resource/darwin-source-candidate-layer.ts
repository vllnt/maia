import { Effect, Layer } from "effect";

import { makeNodeRuntimeError, type NodeRuntimeError } from "../../errors.js";

import { makeDarwinNativeProcessHostBootstrap } from "./darwin-native-host-bootstrap.js";
import {
  type DarwinVouchedTargetExpectation,
  inspectDarwinVouchedTarget,
} from "./darwin-vouch-policy.js";
import type { NativeProcessHostArtifactExpectation } from "./native-host-artifact.js";
import { openNativeProcessHostArtifact } from "./native-host-artifact.js";
import type { NativeProcessHostReleaseIdentity } from "./native-host-release-identity.js";
import { ProcessResourceManager } from "./service.js";

export type DarwinCompatibilitySourceCandidateInput = {
  readonly identity: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath: string;
};

const DARWIN_SYSTEM_GIT_PATH = "/usr/bin/git";

const inspectDarwinSystemGit = Effect.fn(
  "DarwinCompatibilitySourceCandidate.inspectSystemGit",
)(function* (): Effect.fn.Return<
  DarwinVouchedTargetExpectation,
  NodeRuntimeError
> {
  const identity = yield* inspectDarwinVouchedTarget(DARWIN_SYSTEM_GIT_PATH);
  return {
    adapter: "git",
    adapterVersion: "apple-system-git-v1",
    executablePath: identity.path,
    ownerKinds: ["git-inspection"],
    sandboxPolicyRevision: "git-read-only-inspection-v1",
    sha256: identity.sha256,
    vouchPolicyRevision: "adr-009-e2-v1",
  };
});

const unsupportedSourceCandidate = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The darwin-arm64 process-resource source candidate is unavailable.",
  );

const requireDarwinArm64 = (
  identity: NativeProcessHostReleaseIdentity,
): Effect.Effect<void, NodeRuntimeError> =>
  process.platform === "darwin" &&
  process.arch === "arm64" &&
  identity.targetTriple === "darwin-arm64"
    ? Effect.void
    : Effect.fail(unsupportedSourceCandidate());

const artifactExpectation = (
  input: DarwinCompatibilitySourceCandidateInput,
): NativeProcessHostArtifactExpectation => ({
  basename: input.identity.basename,
  nodeExecutablePath: input.nodeExecutablePath,
  protocolVersion: input.identity.protocolVersion,
  sha256: input.identity.sha256,
  targetTriple: input.identity.targetTriple,
});

/**
 * H2 source composition plus the E2 system-Git consumer migration for the
 * exact Darwin compatibility tier. Layer acquisition verifies both the helper
 * and the fixed system Git target. All other targets remain fail-closed;
 * higher-level composition owns Codex's separate durable authorization.
 */
export const makeDarwinCompatibilitySourceCandidateLayer = (
  input: DarwinCompatibilitySourceCandidateInput,
): Layer.Layer<ProcessResourceManager, NodeRuntimeError> => {
  const artifact = artifactExpectation(input);
  return Layer.unwrap(
    Effect.gen(function* () {
      yield* requireDarwinArm64(input.identity);
      yield* Effect.scoped(openNativeProcessHostArtifact(artifact));
      const git = yield* inspectDarwinSystemGit();
      return ProcessResourceManager.configuredNativeLayer({
        artifact,
        bootstrap: makeDarwinNativeProcessHostBootstrap({ targets: [git] }),
      });
    }),
  );
};
