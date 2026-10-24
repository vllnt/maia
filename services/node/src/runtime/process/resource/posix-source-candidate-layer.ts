import { Effect, Layer, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../errors/index.js";

import {
  type DarwinVouchedTargetExpectation,
  inspectDarwinVouchedTarget,
} from "./launch/index.js";
import {
  type NativeHostPlatform,
  nativeHostPlatformForTarget,
  type NativeProcessHostArtifactExpectation,
  type NativeProcessHostReleaseIdentity,
  openNativeProcessHostArtifact,
} from "./native-host/artifact/index.js";
import { makePosixNativeProcessHostBootstrap } from "./native-host/index.js";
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

type SystemTool = NonNullable<NativeHostPlatform["systemGit"]>;

type SystemTools = {
  readonly creds?: SystemTool;
  readonly git: SystemTool;
  readonly security?: SystemTool;
};

/** The system tools of the embedded helper's platform, which must be a POSIX one. */
const requirePosixSystemTools = (
  identity: NativeProcessHostReleaseIdentity,
): Effect.Effect<SystemTools, NodeRuntimeError> => {
  const platform = nativeHostPlatformForTarget(identity.targetTriple, {
    architecture: process.arch,
    platform: process.platform,
  });
  return platform?.posixHelper === true && platform.systemGit !== undefined
    ? Effect.succeed({
        creds: platform.credsTool,
        git: platform.systemGit,
        security: platform.securityTool,
      })
    : Effect.fail(unsupportedSourceCandidate(identity));
};

type SystemToolPolicy = Pick<
  DarwinVouchedTargetExpectation,
  "adapter" | "ownerKinds" | "sandboxPolicyRevision"
>;

const gitPolicy: SystemToolPolicy = {
  adapter: "git",
  ownerKinds: ["git-inspection"],
  sandboxPolicyRevision: "git-read-only-inspection-v1",
};

const securityPolicy: SystemToolPolicy = {
  adapter: "security",
  ownerKinds: ["secret-store"],
  sandboxPolicyRevision: "security-keychain-v1",
};

const credsPolicy: SystemToolPolicy = {
  adapter: "systemd-creds",
  ownerKinds: ["secret-store"],
  sandboxPolicyRevision: "systemd-creds-user-v1",
};

const inspectSystemTool = Effect.fn("PosixSourceCandidate.inspectSystemTool")(
  function* (
    tool: SystemTool,
    policy: SystemToolPolicy,
  ): Effect.fn.Return<DarwinVouchedTargetExpectation, NodeRuntimeError> {
    const identity = yield* inspectDarwinVouchedTarget(
      tool.path,
      policy.adapter,
    );
    return {
      ...policy,
      adapterVersion: tool.adapterVersion,
      executablePath: identity.path,
      sha256: identity.sha256,
      vouchPolicyRevision: "adr-009-e2-v1",
    };
  },
);

/**
 * Git and `security` must pass the vouch policy or the layer fails. The
 * credentials tool is optional: a Linux host without systemd-creds, or one
 * whose copy the policy refuses, still starts the Node, and the opt-in
 * managed secret store alone then fails, with a typed error at its first
 * launch.
 */
export const inspectSystemTargets = Effect.fn(
  "PosixSourceCandidate.inspectSystemTargets",
)(function* (
  tools: SystemTools,
): Effect.fn.Return<DarwinVouchedTargetExpectation[], NodeRuntimeError> {
  const targets = [yield* inspectSystemTool(tools.git, gitPolicy)];
  if (tools.security !== undefined)
    targets.push(yield* inspectSystemTool(tools.security, securityPolicy));
  if (tools.creds !== undefined)
    targets.push(
      ...Option.toArray(
        yield* inspectSystemTool(tools.creds, credsPolicy).pipe(Effect.option),
      ),
    );
  return targets;
});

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
 * verifies the helper next to the Node, the platform's system Git target and
 * the secret-store owner's one tool: `/usr/bin/security` on macOS and, when
 * present, `/usr/bin/systemd-creds` on Linux. Every other target stays
 * fail-closed, and higher-level composition owns the vendors' separate
 * durable authorization.
 */
export const makePosixSourceCandidateLayer = (
  input: PosixSourceCandidateInput,
): Layer.Layer<ProcessResourceManager, NodeRuntimeError> => {
  const artifact = artifactExpectation(input);
  return Layer.unwrap(
    Effect.gen(function* () {
      const tools = yield* requirePosixSystemTools(input.identity);
      yield* Effect.scoped(openNativeProcessHostArtifact(artifact));
      const targets = yield* inspectSystemTargets(tools);
      return ProcessResourceManager.configuredNativeLayer({
        artifact,
        bootstrap: makePosixNativeProcessHostBootstrap({ targets }),
      });
    }),
  );
};
