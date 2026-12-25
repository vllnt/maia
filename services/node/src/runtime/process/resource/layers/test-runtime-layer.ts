import { resolve } from "node:path";

import { Effect, Layer } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import {
  normalizeProcessLaunch,
  type ProcessLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  processResourcePolicy,
} from "../contract/index.js";
import { ProcessResourceManager } from "../manager/index.js";
import type { NativeProcessHostReleaseIdentity } from "../native-host/artifact/index.js";
import { makePosixNativeProcessHostBootstrap } from "../native-host/index.js";

import {
  digest,
  inspectTestDriver,
  makeTestLaunchTargets,
  makeTestTargets,
  requireTestDriver,
  resolveTargetPath,
  testDriverIsSafe,
  type TestLaunchTarget,
  type TestTargetConfiguration,
} from "./test-targets.js";
import { makeTestProcessResourceManager } from "./testing.js";
export { cooperativeTestBaseLaunchTargets } from "./test-targets.js";

type TestRuntimeLayerInput = {
  readonly identity?: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath?: string;
  readonly runtimeRoot: string;
};

const validateExternalCodex = (
  configuration: TestTargetConfiguration,
): Effect.Effect<void, NodeRuntimeError> => {
  if (
    configuration.codexDriver !== undefined &&
    configuration.codexExecutable !== undefined
  ) {
    return Effect.fail(
      makeNodeRuntimeError("path_invalid", "Ambiguous Codex test target."),
    );
  }
  const pin = [
    configuration.codexExecutable,
    configuration.codexExecutableSha256,
    configuration.codexExecutableVersion,
  ];
  const complete =
    pin.every((value) => value === undefined) ||
    pin.every((value) => value !== undefined);
  if (complete) return Effect.void;
  return Effect.fail(
    makeNodeRuntimeError(
      "path_invalid",
      "The Codex test process target pin is incomplete.",
    ),
  );
};

const validateTestDrivers = (
  runtimeRoot: string,
  drivers: readonly (string | undefined)[],
) =>
  Effect.forEach(
    drivers.filter((driver): driver is string => driver !== undefined),
    (driver) => requireTestDriver(runtimeRoot, driver),
    { discard: true },
  );

const darwinTestRuntimeSupported = (
  identity: NativeProcessHostReleaseIdentity | undefined,
): boolean =>
  process.env.MAIA_TEST_MODE === "1" &&
  process.platform === "darwin" &&
  process.arch === "arm64" &&
  identity?.targetTriple === "darwin-arm64";

const cooperativeLinuxTestFixtureEnabled = (
  configuration: TestTargetConfiguration,
): boolean =>
  configuration.cooperativeFixture === true &&
  process.platform === "linux" &&
  (process.arch === "arm64" || process.arch === "x64");

/** Every test hook of this layer, read behind the test-mode gate a release build folds away. */
const testTargetConfiguration = (): TestTargetConfiguration =>
  process.env.MAIA_TEST_MODE === "1"
    ? {
        codexDriver: process.env.MAIA_NODE_TEST_CODEX_DRIVER,
        codexExecutable: process.env.MAIA_NODE_TEST_CODEX_EXECUTABLE,
        codexExecutableSha256:
          process.env.MAIA_NODE_TEST_CODEX_EXECUTABLE_SHA256,
        codexExecutableVersion:
          process.env.MAIA_NODE_TEST_CODEX_EXECUTABLE_VERSION,
        cooperativeFixture:
          process.env.MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE === "1",
        executionDriver: process.env.MAIA_NODE_TEST_EXECUTION_DRIVER,
        gitDriver: process.env.MAIA_NODE_TEST_GIT_DRIVER,
        integrationAuthorization:
          process.env.MAIA_NODE_TEST_INTEGRATION_AUTHORIZATION === "1",
      }
    : {};

const makeConfiguredTestLayer = Effect.fn("TestProcessRuntime.configuredLayer")(
  function* (
    input: {
      readonly identity: NativeProcessHostReleaseIdentity;
      readonly nodeExecutablePath: string;
      readonly runtimeRoot: string;
    },
    configuration: TestTargetConfiguration,
  ) {
    yield* validateExternalCodex(configuration);
    yield* validateTestDrivers(input.runtimeRoot, [
      configuration.gitDriver,
      configuration.executionDriver,
      configuration.codexDriver,
    ]);
    const targets = yield* makeTestTargets(configuration);
    return ProcessResourceManager.configuredNativeLayer({
      artifact: {
        basename: input.identity.basename,
        nodeExecutablePath: resolve(input.nodeExecutablePath),
        protocolVersion: input.identity.protocolVersion,
        sha256: input.identity.sha256,
        targetTriple: input.identity.targetTriple,
      },
      bootstrap: makePosixNativeProcessHostBootstrap({ targets }),
    });
  },
);

const testTargetNotAdmitted = () =>
  makeNodeRuntimeError(
    "transport_failed",
    "The test process target is not admitted.",
  );

const candidateTestLaunchTargets = (
  targets: readonly TestLaunchTarget[],
  request: ProcessResourceLaunchRequest,
  executable: { readonly path: string; readonly sha256: string },
) =>
  targets.filter(
    (target) =>
      target.executablePath === executable.path &&
      target.sha256 === executable.sha256 &&
      target.ownerKinds.includes(request.owner.kind),
  );

const requireAdmittedDriver = Effect.fn("TestProcessRuntime.admitDriver")(
  function* (
    runtimeRoot: string,
    candidates: readonly TestLaunchTarget[],
    request: ProcessResourceLaunchRequest,
  ) {
    if (
      candidates.some((target) => target.requiredFirstArgument === undefined)
    ) {
      return;
    }
    const firstArgument = request.arguments_[0];
    if (firstArgument === undefined) {
      return yield* Effect.fail(testTargetNotAdmitted());
    }
    const identity = yield* inspectTestDriver(runtimeRoot, firstArgument);
    if (!testDriverIsSafe(identity)) {
      return yield* Effect.fail(testTargetNotAdmitted());
    }
    const sha256 = yield* digest(identity.canonicalDriver);
    if (
      !candidates.some(
        (target) =>
          target.requiredFirstArgument?.executablePath ===
            identity.canonicalDriver &&
          target.requiredFirstArgument.sha256 === sha256,
      )
    ) {
      return yield* Effect.fail(testTargetNotAdmitted());
    }
  },
);

const admitTestLaunch = (
  runtimeRoot: string,
  targets: readonly TestLaunchTarget[],
) =>
  Effect.fn("TestProcessRuntime.admitLaunch")(function* (
    request: ProcessResourceLaunchRequest,
  ) {
    const normalized = normalizeProcessLaunch(request);
    if (normalized.state === "invalid") {
      return yield* Effect.fail(normalized.error);
    }
    const executablePath = yield* resolveTargetPath(
      normalized.request.executable,
    );
    const sha256 = yield* digest(executablePath);
    const candidates = candidateTestLaunchTargets(targets, normalized.request, {
      path: executablePath,
      sha256,
    });
    if (candidates.length === 0) {
      return yield* Effect.fail(testTargetNotAdmitted());
    }
    yield* requireAdmittedDriver(runtimeRoot, candidates, normalized.request);
    return normalized.request;
  });

export const makeCooperativeTestLaunchAdmission = Effect.fn(
  "TestProcessRuntime.cooperativeAdmission",
)(function* (runtimeRoot: string, configuration: TestTargetConfiguration) {
  yield* validateExternalCodex(configuration);
  const targets = yield* makeTestLaunchTargets(runtimeRoot, configuration);
  return admitTestLaunch(runtimeRoot, targets);
});

const invalidTestAuthorization = () =>
  makeNodeRuntimeError(
    "transport_failed",
    "The cooperative test authorization is invalid.",
  );

const codexTestAuthorizationMatches = (
  request: ProcessResourceLaunchRequest,
  authorization: ProcessLaunchAuthorization,
): boolean => {
  const codex = authorization.codex;
  return (
    authorization.piRpc === undefined &&
    codex !== undefined &&
    (request.owner.kind === "codex-probe" ||
      request.owner.kind === "codex-session") &&
    codex.vouchTarget.adapter === "codex" &&
    codex.vouchTarget.executablePath === request.executable &&
    codex.vouchTarget.ownerKinds.includes(request.owner.kind) &&
    codex.policy.adapterVersion === codex.vouchTarget.adapterVersion &&
    codex.policy.sandboxPolicyRevision ===
      codex.vouchTarget.sandboxPolicyRevision &&
    codex.policy.vouchPolicyRevision === codex.vouchTarget.vouchPolicyRevision
  );
};

export const authorizeCooperativeCodexTestLaunch = Effect.fn(
  "TestProcessRuntime.authorizeCooperativeCodexLaunch",
)(function* (
  request: ProcessResourceLaunchRequest,
  authorization?: ProcessLaunchAuthorization,
) {
  if (
    authorization === undefined ||
    !codexTestAuthorizationMatches(request, authorization)
  ) {
    return yield* Effect.fail(invalidTestAuthorization());
  }
  const executablePath = yield* resolveTargetPath(request.executable);
  const executableSha256 = yield* digest(executablePath);
  if (authorization.codex?.vouchTarget.sha256 !== executableSha256) {
    return yield* Effect.fail(invalidTestAuthorization());
  }
  return authorization;
});

const makeCooperativeLinuxTestLayer = Effect.fn(
  "TestProcessRuntime.cooperativeLinuxLayer",
)(function* (runtimeRoot: string, configuration: TestTargetConfiguration) {
  const admitRequest = yield* makeCooperativeTestLaunchAdmission(
    runtimeRoot,
    configuration,
  );
  const fixture = makeTestProcessResourceManager({
    admitRequest,
    ...(configuration.integrationAuthorization === true
      ? { authorizeRequest: authorizeCooperativeCodexTestLaunch }
      : {}),
    maximumActiveProcesses: processResourcePolicy.maximumActiveTrees,
    reportUnknownCleanup: true,
  });
  return Layer.succeed(
    ProcessResourceManager,
    ProcessResourceManager.of(fixture.manager),
  );
});

const makeDarwinTestLayer = (
  input: TestRuntimeLayerInput,
  configuration: TestTargetConfiguration,
) =>
  darwinTestRuntimeSupported(input.identity) &&
  input.identity !== undefined &&
  input.nodeExecutablePath !== undefined
    ? makeConfiguredTestLayer(
        {
          identity: input.identity,
          nodeExecutablePath: input.nodeExecutablePath,
          runtimeRoot: input.runtimeRoot,
        },
        configuration,
      )
    : Effect.succeed(ProcessResourceManager.layer);

export const makeTestRuntimeProcessResourceLayer = Effect.fn(
  "TestProcessRuntime.layer",
)(function* (
  input: TestRuntimeLayerInput,
): Effect.fn.Return<
  Layer.Layer<ProcessResourceManager, NodeRuntimeError>,
  NodeRuntimeError
> {
  const configuration = testTargetConfiguration();
  if (cooperativeLinuxTestFixtureEnabled(configuration)) {
    return yield* makeCooperativeLinuxTestLayer(
      input.runtimeRoot,
      configuration,
    );
  }
  return yield* makeDarwinTestLayer(input, configuration);
});
