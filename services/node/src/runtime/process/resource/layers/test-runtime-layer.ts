import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";

import { Effect, Layer } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import {
  normalizeProcessLaunch,
  type ProcessLaunchAuthorization,
  type ProcessOwnerKind,
  type ProcessResourceLaunchRequest,
  processResourcePolicy,
} from "../contract/index.js";
import type { DarwinVouchedTargetExpectation } from "../launch/index.js";
import { ProcessResourceManager } from "../manager/index.js";
import type { NativeProcessHostReleaseIdentity } from "../native-host/artifact/index.js";
import { makePosixNativeProcessHostBootstrap } from "../native-host/index.js";

import { makeTestProcessResourceManager } from "./testing.js";

const maximumTestDriverBytes = 1024 * 1024;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;

type TestTargetConfiguration = {
  readonly codexDriver?: string;
  readonly codexExecutable?: string;
  readonly codexExecutableSha256?: string;
  readonly codexExecutableVersion?: string;
  readonly cooperativeFixture?: boolean;
  readonly executionDriver?: string;
  readonly gitDriver?: string;
  readonly integrationAuthorization?: boolean;
};

type TestLaunchTarget = {
  readonly executablePath: string;
  readonly ownerKinds: readonly ProcessOwnerKind[];
  readonly requiredFirstArgument?: {
    readonly executablePath: string;
    readonly sha256: string;
  };
  readonly sha256: string;
};

type TestRuntimeLayerInput = {
  readonly identity?: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath?: string;
  readonly runtimeRoot: string;
};

const digest = (path: string): Effect.Effect<string, NodeRuntimeError> =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "path_invalid",
        "The test process target identity is unavailable.",
      ),
    try: async () =>
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
  });

const inspectTestDriver = (runtimeRoot: string, driver: string) =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "path_invalid",
        "The test process driver is unavailable.",
      ),
    try: async () => {
      const [canonicalRoot, canonicalDriver, metadata] = await Promise.all([
        realpath(runtimeRoot),
        realpath(driver),
        lstat(driver, { bigint: true }),
      ]);
      return { canonicalDriver, canonicalRoot, metadata };
    },
  });

const testDriverIsSafe = (
  identity: Effect.Success<ReturnType<typeof inspectTestDriver>>,
): boolean => {
  const { canonicalDriver, canonicalRoot, metadata } = identity;
  const owned =
    typeof process.getuid !== "function" ||
    metadata.uid === BigInt(process.getuid());
  return (
    canonicalDriver.startsWith(`${canonicalRoot}${sep}`) &&
    metadata.isFile() &&
    !metadata.isSymbolicLink() &&
    owned &&
    metadata.size > 0n &&
    metadata.size <= BigInt(maximumTestDriverBytes) &&
    (Number(metadata.mode) & 0o022) === 0
  );
};

const requireTestDriver = Effect.fn("TestProcessRuntime.requireDriver")(
  function* (runtimeRoot: string, driver: string) {
    if (!isAbsolute(driver)) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The test process driver path is invalid.",
        ),
      );
    }
    const identity = yield* inspectTestDriver(runtimeRoot, driver);
    if (!testDriverIsSafe(identity)) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The test process driver is unsafe.",
        ),
      );
    }
  },
);

type TestTargetInput = {
  readonly adapter: "codex" | "git" | "terminal";
  readonly adapterVersion?: string;
  readonly executablePath: string;
  readonly expectedSha256?: string;
  readonly ownerKinds: DarwinVouchedTargetExpectation["ownerKinds"];
};

const resolveTargetPath = (path: string) =>
  Effect.tryPromise({
    catch: () =>
      makeNodeRuntimeError(
        "path_invalid",
        "The test process target is unavailable.",
      ),
    try: async () => {
      await access(path, constants.X_OK);
      return realpath(path);
    },
  });

const requirePinnedDigest = (
  expectedSha256: string | undefined,
  actualSha256: string,
): Effect.Effect<void, NodeRuntimeError> =>
  expectedSha256 === undefined ||
  (SHA256_HEX_PATTERN.test(expectedSha256) && expectedSha256 === actualSha256)
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The test process target digest does not match its pin.",
        ),
      );

const target = Effect.fn("TestProcessRuntime.target")(function* (
  input: TestTargetInput,
) {
  const executablePath = yield* resolveTargetPath(input.executablePath);
  const sha256 = yield* digest(executablePath);
  yield* requirePinnedDigest(input.expectedSha256, sha256);
  return {
    adapter: input.adapter,
    adapterVersion: input.adapterVersion ?? `node-test-${process.version}`,
    executablePath,
    ownerKinds: input.ownerKinds,
    sandboxPolicyRevision: "adr-009-test-runtime-v1",
    sha256,
    vouchPolicyRevision: "adr-009-test-runtime-v1",
  } satisfies DarwinVouchedTargetExpectation;
});

const launchTarget = Effect.fn("TestProcessRuntime.launchTarget")(function* (
  executablePath: string,
  ownerKinds: readonly ProcessOwnerKind[],
  expectedSha256?: string,
) {
  const canonicalPath = yield* resolveTargetPath(executablePath);
  const sha256 = yield* digest(canonicalPath);
  yield* requirePinnedDigest(expectedSha256, sha256);
  return {
    executablePath: canonicalPath,
    ownerKinds,
    sha256,
  } satisfies TestLaunchTarget;
});

const driverLaunchTarget = Effect.fn("TestProcessRuntime.driverLaunchTarget")(
  function* (
    runtimeRoot: string,
    driver: string,
    ownerKinds: readonly ProcessOwnerKind[],
  ) {
    const identity = yield* inspectTestDriver(runtimeRoot, driver);
    if (!testDriverIsSafe(identity)) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "path_invalid",
          "The test process driver is unsafe.",
        ),
      );
    }
    const sha256 = yield* digest(identity.canonicalDriver);
    return {
      executablePath: identity.canonicalDriver,
      ownerKinds,
      sha256,
    } satisfies TestLaunchTarget;
  },
);

const optionalNodeTarget = (
  adapter: "codex" | "git" | "terminal",
  driver: string | undefined,
  ownerKinds: DarwinVouchedTargetExpectation["ownerKinds"],
) =>
  driver === undefined
    ? Effect.succeed<readonly DarwinVouchedTargetExpectation[]>([])
    : target({ adapter, executablePath: process.execPath, ownerKinds }).pipe(
        Effect.map((value) => [value]),
      );

const externalCodexTargets = (configuration: TestTargetConfiguration) =>
  configuration.codexExecutable === undefined
    ? Effect.succeed<readonly DarwinVouchedTargetExpectation[]>([])
    : target({
        adapter: "codex",
        adapterVersion: `codex-test-${configuration.codexExecutableVersion ?? "unknown"}`,
        executablePath: configuration.codexExecutable,
        expectedSha256: configuration.codexExecutableSha256,
        ownerKinds: ["codex-probe", "codex-session"],
      }).pipe(Effect.map((value) => [value]));

export const cooperativeTestBaseLaunchTargets = (
  platform: NodeJS.Platform,
): readonly {
  readonly executablePath: string;
  readonly ownerKinds: readonly ProcessOwnerKind[];
}[] => {
  const git = {
    executablePath: "/usr/bin/git",
    ownerKinds: ["git-inspection"] as const,
  };
  return platform === "darwin"
    ? [
        git,
        {
          executablePath: "/bin/zsh",
          ownerKinds: ["interactive-terminal"],
        },
      ]
    : [git];
};

const optionalNodeDriverLaunchTarget = (
  runtimeRoot: string,
  driver: string | undefined,
  ownerKinds: readonly ProcessOwnerKind[],
) =>
  driver === undefined
    ? Effect.succeed<readonly TestLaunchTarget[]>([])
    : Effect.all({
        driver: driverLaunchTarget(runtimeRoot, driver, ownerKinds),
        node: launchTarget(process.execPath, ownerKinds),
      }).pipe(
        Effect.map(({ driver: driverIdentity, node }) => [
          {
            ...node,
            requiredFirstArgument: {
              executablePath: driverIdentity.executablePath,
              sha256: driverIdentity.sha256,
            },
          },
        ]),
      );

const externalCodexLaunchTargets = (configuration: TestTargetConfiguration) =>
  configuration.codexExecutable === undefined
    ? Effect.succeed<readonly TestLaunchTarget[]>([])
    : launchTarget(
        configuration.codexExecutable,
        ["codex-probe", "codex-session"],
        configuration.codexExecutableSha256,
      ).pipe(Effect.map((value) => [value]));

const testLaunchTargetEffects = (
  runtimeRoot: string,
  configuration: TestTargetConfiguration,
) =>
  [
    Effect.forEach(
      cooperativeTestBaseLaunchTargets(process.platform),
      (entry) => launchTarget(entry.executablePath, entry.ownerKinds),
    ),
    optionalNodeDriverLaunchTarget(runtimeRoot, configuration.gitDriver, [
      "git-inspection",
    ]),
    optionalNodeDriverLaunchTarget(runtimeRoot, configuration.executionDriver, [
      "execution-command",
    ]),
    optionalNodeDriverLaunchTarget(runtimeRoot, configuration.codexDriver, [
      "codex-probe",
      "codex-session",
    ]),
    externalCodexLaunchTargets(configuration),
  ] as const;

const makeTestLaunchTargets = Effect.fn("TestProcessRuntime.launchTargets")(
  function* (runtimeRoot: string, configuration: TestTargetConfiguration) {
    const groups = yield* Effect.all(
      testLaunchTargetEffects(runtimeRoot, configuration),
    );
    return groups.flat();
  },
);

const makeTestTargets = Effect.fn("TestProcessRuntime.targets")(function* (
  configuration: TestTargetConfiguration,
) {
  const targets = yield* Effect.all([
    target({
      adapter: "git",
      executablePath: "/usr/bin/git",
      ownerKinds: ["git-inspection"],
    }),
    target({
      adapter: "terminal",
      executablePath: "/bin/zsh",
      ownerKinds: ["interactive-terminal"],
    }),
    optionalNodeTarget("git", configuration.gitDriver, ["git-inspection"]),
    optionalNodeTarget("codex", configuration.codexDriver, [
      "codex-probe",
      "codex-session",
    ]),
    externalCodexTargets(configuration),
  ]);
  return [targets[0], targets[1], ...targets[2], ...targets[3], ...targets[4]];
});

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
