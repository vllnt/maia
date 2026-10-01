import { Effect, Layer } from "effect";

import { makeNodeRuntimeError, type NodeRuntimeError } from "../../errors.js";

import {
  type DarwinVouchedTargetExpectation,
  inspectDarwinVouchedTarget,
} from "./darwin-vouch-policy.js";
import type { NativeProcessHostArtifactExpectation } from "./native-host-artifact.js";
import { openNativeProcessHostArtifact } from "./native-host-artifact.js";
import {
  type NativeHostPlatform,
  nativeHostPlatformForTarget,
} from "./native-host-platform.js";
import type { NativeProcessHostReleaseIdentity } from "./native-host-release-identity.js";
import { makePosixNativeProcessHostBootstrap } from "./posix-native-host-bootstrap.js";
import { ProcessResourceManager } from "./service.js";

export type PosixSourceCandidateInput = {
  readonly identity: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath: string;
};

const unsupportedSourceCandidate = (
  identity: NativeProcessHostReleaseIdentity,
): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    `The ${identity.targetTriple} process-resource source candidate is unavailable.`,
  );

type SystemGit = NonNullable<NativeHostPlatform["systemGit"]>;

/** The system Git of the embedded helper's platform, which must be a POSIX one. */
const requirePosixSystemGit = (
  identity: NativeProcessHostReleaseIdentity,
): Effect.Effect<SystemGit, NodeRuntimeError> => {
  const platform = nativeHostPlatformForTarget(identity.targetTriple, {
    architecture: process.arch,
    platform: process.platform,
  });
  return platform?.posixHelper === true && platform.systemGit !== undefined
    ? Effect.succeed(platform.systemGit)
    : Effect.fail(unsupportedSourceCandidate(identity));
};

const inspectSystemGit = Effect.fn("PosixSourceCandidate.inspectSystemGit")(
  function* (
    git: SystemGit,
  ): Effect.fn.Return<DarwinVouchedTargetExpectation, NodeRuntimeError> {
    const identity = yield* inspectDarwinVouchedTarget(git.path);
    return {
      adapter: "git",
      adapterVersion: git.adapterVersion,
      executablePath: identity.path,
      ownerKinds: ["git-inspection"],
      sandboxPolicyRevision: "git-read-only-inspection-v1",
      sha256: identity.sha256,
      vouchPolicyRevision: "adr-009-e2-v1",
    };
  },
);

const artifactExpectation = (
  input: PosixSourceCandidateInput,
): NativeProcessHostArtifactExpectation => ({
  basename: input.identity.basename,
  nodeExecutablePath: input.nodeExecutablePath,
  protocolVersion: input.identity.protocolVersion,
  sha256: input.identity.sha256,
  targetTriple: input.identity.targetTriple,
});

/**
 * Process resources for the POSIX helpers (macOS and Linux). Layer acquisition
 * verifies the helper next to the Node and the platform's system Git target;
 * every other target stays fail-closed, and higher-level composition owns the
 * vendors' separate durable authorization.
 */
export const makePosixSourceCandidateLayer = (
  input: PosixSourceCandidateInput,
): Layer.Layer<ProcessResourceManager, NodeRuntimeError> => {
  const artifact = artifactExpectation(input);
  return Layer.unwrap(
    Effect.gen(function* () {
      const systemGit = yield* requirePosixSystemGit(input.identity);
      yield* Effect.scoped(openNativeProcessHostArtifact(artifact));
      const git = yield* inspectSystemGit(systemGit);
      return ProcessResourceManager.configuredNativeLayer({
        artifact,
        bootstrap: makePosixNativeProcessHostBootstrap({ targets: [git] }),
      });
    }),
  );
};
