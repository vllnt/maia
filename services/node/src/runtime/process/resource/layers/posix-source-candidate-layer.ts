import { Effect, Layer, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import { TERMINAL_LOGIN_SHELLS } from "../contract/index.js";
import {
  type DarwinVouchedTargetExpectation,
  inspectDarwinVouchedTarget,
} from "../launch/index.js";
import { ProcessResourceManager } from "../manager/index.js";
import {
  type NativeHostPlatform,
  nativeHostPlatformForTarget,
  type NativeProcessHostArtifactExpectation,
  type NativeProcessHostReleaseIdentity,
  openNativeProcessHostArtifact,
} from "../native-host/artifact/index.js";
import { makePosixNativeProcessHostBootstrap } from "../native-host/index.js";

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
  readonly bwrap?: SystemTool;
  readonly creds?: SystemTool;
  readonly git: SystemTool;
  readonly security?: SystemTool;
  /** Login shells a Terminal may run, by absolute path. */
  readonly shells?: readonly string[];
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
        bwrap: platform.bwrapTool,
        creds: platform.credsTool,
        git: platform.systemGit,
        security: platform.securityTool,
        shells: TERMINAL_LOGIN_SHELLS,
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

/** Bubblewrap starts the contained scripts (Project setup, routine prechecks) and nothing else. */
const bwrapPolicy: SystemToolPolicy = {
  adapter: "bubblewrap",
  ownerKinds: ["execution-command"],
  sandboxPolicyRevision: "bubblewrap-contained-script-v1",
};

const terminalPolicy: SystemToolPolicy = {
  adapter: "terminal",
  ownerKinds: ["interactive-terminal"],
  sandboxPolicyRevision: "local-user-interactive-terminal-v1",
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
 * Each listed login shell this host has, pinned by its digest at startup. The
 * layer skips a shell the host lacks or the policy refuses, so a Terminal on
 * an account with that shell fails at launch. A shell update needs a Node
 * restart.
 */
const inspectTerminalShells = (shells: readonly string[]) =>
  Effect.forEach(shells, (path) =>
    inspectSystemTool(
      { adapterVersion: "login-shell-v1", path },
      terminalPolicy,
    ).pipe(Effect.option),
  ).pipe(Effect.map((inspected) => inspected.flatMap(Option.toArray)));

/**
 * Git and `security` must pass the vouch policy or the layer fails. The
 * credentials tool and bubblewrap are optional: a Linux host without one, or
 * whose copy the policy refuses, still starts the Node, and what needs it
 * then fails, with a typed error at its first launch: the opt-in managed
 * secret store, or a Project setup script and a routine precheck.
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
  if (tools.bwrap !== undefined)
    targets.push(
      ...Option.toArray(
        yield* inspectSystemTool(tools.bwrap, bwrapPolicy).pipe(Effect.option),
      ),
    );
  targets.push(...(yield* inspectTerminalShells(tools.shells ?? [])));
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
 * verifies the helper next to the Node, the platform's system Git target,
 * the secret-store owner's one tool (`/usr/bin/security` on macOS and, when
 * present, `/usr/bin/systemd-creds` on Linux), Linux's `/usr/bin/bwrap` when
 * present and root-owned, and the listed login shells the host has. Every other target stays fail-closed, and higher-level
 * composition owns the vendors' separate durable authorization.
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
