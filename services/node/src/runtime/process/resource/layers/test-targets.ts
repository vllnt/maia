import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, sep } from "node:path";

import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import type { ProcessOwnerKind } from "../contract/index.js";
import type { DarwinVouchedTargetExpectation } from "../launch/index.js";

const maximumTestDriverBytes = 1024 * 1024;

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/u;

export type TestTargetConfiguration = {
  readonly codexDriver?: string;
  readonly codexExecutable?: string;
  readonly codexExecutableSha256?: string;
  readonly codexExecutableVersion?: string;
  readonly cooperativeFixture?: boolean;
  readonly executionDriver?: string;
  readonly gitDriver?: string;
  readonly integrationAuthorization?: boolean;
};

export type TestLaunchTarget = {
  readonly executablePath: string;
  readonly ownerKinds: readonly ProcessOwnerKind[];
  readonly requiredFirstArgument?: {
    readonly executablePath: string;
    readonly sha256: string;
  };
  readonly sha256: string;
};

export const digest = (path: string): Effect.Effect<string, NodeRuntimeError> =>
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

export const inspectTestDriver = (runtimeRoot: string, driver: string) =>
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

export const testDriverIsSafe = (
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

export const requireTestDriver = Effect.fn("TestProcessRuntime.requireDriver")(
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

export const resolveTargetPath = (path: string) =>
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

export const makeTestLaunchTargets = Effect.fn(
  "TestProcessRuntime.launchTargets",
)(function* (runtimeRoot: string, configuration: TestTargetConfiguration) {
  const groups = yield* Effect.all(
    testLaunchTargetEffects(runtimeRoot, configuration),
  );
  return groups.flat();
});

export const makeTestTargets = Effect.fn("TestProcessRuntime.targets")(
  function* (configuration: TestTargetConfiguration) {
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
    return [
      targets[0],
      targets[1],
      ...targets[2],
      ...targets[3],
      ...targets[4],
    ];
  },
);
