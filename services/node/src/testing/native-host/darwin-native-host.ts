import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream, lstatSync } from "node:fs";
import { access, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { Clock, Effect, Stream } from "effect";
import { afterAll, beforeAll } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/index.js";
import type {
  ManagedProcess,
  ManagedProcessSnapshot,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
  RegisteredProcessResourceLaunchRequest,
} from "../../runtime/process/resource/contract/index.js";
import { TERMINAL_PATH } from "../../runtime/process/resource/contract/index.js";
import { ProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { DarwinVouchedTargetExpectation } from "../../runtime/process/resource/launch/index.js";
import type { NativeProcessHostArtifactExpectation } from "../../runtime/process/resource/native-host/artifact/index.js";
import {
  makePosixNativeProcessHostBootstrap,
  nativeProcessHostAdapterLayer,
} from "../../runtime/process/resource/native-host/index.js";

import {
  fixturePollInterval,
  fixtureWaitMilliseconds,
  waitFor,
} from "./fixture-wait.js";

export const execFilePromise = promisify(execFile);
export const packageRoot = resolve(import.meta.dirname, "../../..");
export const repositoryRoot = resolve(packageRoot, "../..");
export const buildScript = join(packageRoot, "scripts/build-process-host.mjs");
export const g2ReleaseManifestInput =
  process.env.MAIA_DARWIN_G2_RELEASE_MANIFEST;
export const g2CodexExecutableInput =
  process.env.MAIA_DARWIN_G2_CODEX_EXECUTABLE;
export const supportsDarwinHost =
  process.platform === "darwin" && process.arch === "arm64";
export const noSignal: null = JSON.parse("null");
export const maximumG2ExecutablePathBytes = 4096;
export const sha256Hex = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");
export const shellSingleQuote = (value: string): string =>
  `'${value.replaceAll("'", `'\\''`)}'`;
export const nativeCodexDriverSource = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

let buffer = "";
let initialized = false;
let descendant;
const write = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const startDescendant = () => {
  if (descendant !== undefined) return;
  descendant = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], {
    detached: true,
    stdio: "ignore"
  });
  if (descendant.pid === undefined) process.exit(12);
  descendant.unref();
  writeFileSync(join(process.cwd(), "codex-native-descendant.pid"), String(descendant.pid) + "\\n", { encoding: "utf8" });
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const value = JSON.parse(line);
    if (value.method === "initialize") {
      write({ id: 0, result: { codexHome: "/private/codex", platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/0.147.0 (native-consumer-proof)" } });
    } else if (value.method === "initialized") {
      initialized = true;
    } else if (value.method === "account/read" && initialized) {
      write({ id: 1, result: { account: null, requiresOpenaiAuth: true } });
    } else if (value.method === "thread/start") {
      startDescendant();
      write({ id: 2, result: {
        activePermissionProfile: null,
        approvalPolicy: "never",
        approvalsReviewer: "user",
        cwd: value.params.cwd,
        instructionSources: [],
        model: "maia-non-model-fixture",
        modelProvider: "maia-fixture",
        multiAgentMode: "explicitRequestOnly",
        runtimeWorkspaceRoots: [value.params.cwd],
        sandbox: { type: "readOnly" },
        thread: {
          canAcceptDirectInput: true,
          cliVersion: "0.147.0",
          createdAt: 1,
          cwd: value.params.cwd,
          ephemeral: false,
          extra: null,
          historyMode: "legacy",
          id: "runtime_thread_native_consumer",
          modelProvider: "maia-fixture",
          preview: "",
          sessionId: "runtime_session_native_consumer",
          source: "appServer",
          status: { type: "idle" },
          turns: [],
          updatedAt: 1
        }
      } });
    } else if (value.method === "thread/name/set") {
      write({ id: 3, result: {} });
    } else if (value.method === "turn/start") {
      writeFileSync(join(process.cwd(), "codex-native-synthetic-turn.marker"), "synthetic-no-model\\n", { encoding: "utf8" });
      const turn = { id: "runtime_turn_native_consumer", items: [], status: "inProgress" };
      write({ method: "turn/started", params: { threadId: "runtime_thread_native_consumer", turn } });
      write({ id: 4, result: { turn } });
    } else if (value.method === "turn/interrupt") {
      const turn = { id: "runtime_turn_native_consumer", items: [], status: "interrupted" };
      write({ id: 5, result: {} });
      write({ method: "turn/completed", params: { threadId: "runtime_thread_native_consumer", turn } });
    }
  }
});
setInterval(() => undefined, 1000);
`;

export type BuiltNativeFixture = {
  readonly artifact: NativeProcessHostArtifactExpectation;
  readonly hostPath: string;
  readonly hostTestFixturePath: string;
  readonly outboundQueueFixturePath: string;
  readonly releaseArtifact: boolean;
  readonly root: string;
  readonly target: DarwinVouchedTargetExpectation;
  readonly terminalTarget: DarwinVouchedTargetExpectation;
};

export let fixture: BuiltNativeFixture;

export const digest = (path: string): Promise<string> =>
  new Promise((resolveDigest, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path, { highWaterMark: 64 * 1024 });
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.once("error", reject);
    stream.once("end", () => {
      resolveDigest(hash.digest("hex"));
    });
  });

export type G2ReleaseArtifact = {
  readonly hostPath: string;
  readonly nodeExecutablePath: string;
  readonly sha256: string;
};

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type G2ManifestEntry = { readonly path: string; readonly sha256: string };

const readG2ManifestEntry = (manifest: unknown): G2ManifestEntry => {
  if (!isObject(manifest) || !Array.isArray(manifest.artifacts)) {
    throw new TypeError("The G2 release manifest is invalid.");
  }
  const entry = manifest.artifacts.find(
    (candidate) => isObject(candidate) && candidate.role === "native-helper",
  );
  if (
    !isObject(entry) ||
    typeof entry.path !== "string" ||
    typeof entry.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(entry.sha256)
  ) {
    throw new TypeError("The G2 native release artifact is invalid.");
  }
  return { path: entry.path, sha256: entry.sha256 };
};

export const readG2ReleaseArtifact = async (
  input: string,
): Promise<G2ReleaseArtifact> => {
  const manifestPath = resolve(packageRoot, input);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  const entry = readG2ManifestEntry(manifest);
  const hostPath = resolve(repositoryRoot, entry.path);
  if (!hostPath.startsWith(`${repositoryRoot}${sep}`)) {
    throw new TypeError("The G2 native release artifact path is invalid.");
  }
  const sha256 = await digest(hostPath);
  if (sha256 !== entry.sha256) {
    throw new TypeError("The G2 native release artifact digest is stale.");
  }
  return {
    hostPath,
    nodeExecutablePath: join(dirname(hostPath), "maia-node.mjs"),
    sha256,
  };
};

type BuiltFixturePaths = {
  readonly hostPath: string;
  readonly hostTestFixturePath: string;
  readonly outboundQueueFixturePath: string;
  readonly targetPath: string;
};

const buildFixturePaths = async (
  root: string,
  release: G2ReleaseArtifact | undefined,
): Promise<BuiltFixturePaths> => {
  const hostPath =
    release?.hostPath ?? join(root, "maia-process-host-darwin-arm64");
  const targetPath = join(root, "maia-vouched-target");
  const outboundQueueFixturePath = join(root, "maia-outbound-queue-test");
  const hostTestFixturePath = join(root, "maia-darwin-host-test");
  await execFilePromise(process.execPath, [
    buildScript,
    ...(release === undefined ? ["--output", hostPath] : []),
    "--fixture-output",
    targetPath,
    "--queue-fixture-output",
    outboundQueueFixturePath,
    "--host-test-output",
    hostTestFixturePath,
  ]);
  return {
    hostPath,
    hostTestFixturePath,
    outboundQueueFixturePath,
    targetPath,
  };
};

const fixtureArtifact = async (
  root: string,
  release: G2ReleaseArtifact | undefined,
  hostPath: string,
): Promise<NativeProcessHostArtifactExpectation> => ({
  basename: "maia-process-host-darwin-arm64",
  nodeExecutablePath: release?.nodeExecutablePath ?? join(root, "maia-node"),
  protocolVersion: 3,
  sha256: release?.sha256 ?? (await digest(hostPath)),
  targetTriple: "darwin-arm64",
});

const fixtureTarget = async (
  targetPath: string,
): Promise<DarwinVouchedTargetExpectation> => ({
  adapter: "git",
  adapterVersion: "test-v1",
  executablePath: targetPath,
  ownerKinds: ["git-inspection"],
  sandboxPolicyRevision: "test-sandbox-v1",
  sha256: await digest(targetPath),
  vouchPolicyRevision: "test-vouch-v1",
});

const terminalFixtureTarget =
  async (): Promise<DarwinVouchedTargetExpectation> => ({
    adapter: "terminal",
    adapterVersion: "darwin-login-zsh-test-v1",
    executablePath: "/bin/zsh",
    ownerKinds: ["interactive-terminal"],
    sandboxPolicyRevision: "unsandboxed-cooperative-user-v1",
    sha256: await digest("/bin/zsh"),
    vouchPolicyRevision: "interactive-terminal-test-v1",
  });

export const buildFixture = async (): Promise<BuiltNativeFixture> => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "maia-darwin-host-")),
  );
  const release =
    g2ReleaseManifestInput === undefined
      ? undefined
      : await readG2ReleaseArtifact(g2ReleaseManifestInput);
  const paths = await buildFixturePaths(root, release);
  return {
    artifact: await fixtureArtifact(root, release, paths.hostPath),
    hostPath: paths.hostPath,
    hostTestFixturePath: paths.hostTestFixturePath,
    outboundQueueFixturePath: paths.outboundQueueFixturePath,
    releaseArtifact: release !== undefined,
    root,
    target: await fixtureTarget(paths.targetPath),
    terminalTarget: await terminalFixtureTarget(),
  };
};

export const request = (
  arguments_: readonly string[],
  overrides: Partial<RegisteredProcessResourceLaunchRequest> = {},
): RegisteredProcessResourceLaunchRequest => ({
  arguments_,
  environment: {},
  executable: fixture.target.executablePath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 10_000,
  },
  owner: { commandId: "command_native", kind: "git-inspection" },
  selectedTier: "vouched_runtime",
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: fixture.root,
  ...overrides,
});

export const managerRequest = (
  arguments_: readonly string[],
): ProcessResourceLaunchRequest => {
  const input = request(arguments_);
  return {
    arguments_: input.arguments_,
    environment: input.environment,
    executable: input.executable,
    limits: input.limits,
    owner: input.owner,
    standardInput: input.standardInput,
    streamLimits: input.streamLimits,
    workingDirectory: input.workingDirectory,
  };
};

export const requiredEnvironment = (
  key: "HOME" | "LOGNAME" | "USER",
): string => {
  const value = process.env[key];
  if (value === undefined || value.length === 0) {
    throw new Error(`The ${key} environment value is unavailable.`);
  }
  return value;
};

const terminalEnvironment = (): Readonly<Record<string, string>> => ({
  ["COLORTERM"]: "truecolor",
  ["HOME"]: fixture.root,
  ["LANG"]: "C",
  ["LOGNAME"]: requiredEnvironment("LOGNAME"),
  ["PATH"]: TERMINAL_PATH,
  ["SHELL"]: "/bin/zsh",
  ["TERM"]: "xterm-256color",
  ["USER"]: requiredEnvironment("USER"),
});

const terminalRepositoryAuthority = () => {
  const authority = lstatSync(fixture.root, { bigint: true });
  return {
    gitCommonDevice: authority.dev.toString(),
    gitCommonDirectory: fixture.root,
    gitCommonInode: authority.ino.toString(),
    rootDevice: authority.dev.toString(),
    rootInode: authority.ino.toString(),
    rootPath: fixture.root,
  };
};

const terminalIdentity = (terminalId: string) => ({
  columns: 80,
  generation: 1,
  nativeOperationSequence: 1,
  rows: 24,
  terminalId,
});

const terminalLimits = {
  maximumCpuTimeMilliseconds: 60_000,
  maximumMemoryBytes: 512 * 1024 * 1024,
  maximumProcessCount: 16,
  maximumWallTimeMilliseconds: 10_000,
} as const;

const terminalStreamLimits = {
  maximumDataChunkBytes: 32 * 1024,
  maximumPendingInputBytes: 64 * 1024,
  maximumPendingOutputBytes: 256 * 1024,
} as const;

export const terminalManagerRequest = (
  terminalId: string,
): ProcessResourceLaunchRequest => ({
  arguments_: ["-l"],
  environment: terminalEnvironment(),
  executable: "/bin/zsh",
  interactiveTerminal: terminalIdentity(terminalId),
  limits: terminalLimits,
  owner: {
    kind: "interactive-terminal",
    terminalId,
    workspaceId: "workspace_native_terminal",
  },
  repositoryAuthority: terminalRepositoryAuthority(),
  standardInput: "pipe",
  streamLimits: terminalStreamLimits,
  workingDirectory: fixture.root,
});

/**
 * A launch of the fixture target itself under a PTY, with no shell between
 * the helper and the target, so the target keeps the signal dispositions
 * the helper gave it. Pair it with `terminalTargetLayer`.
 */
export const terminalTargetRequest = (
  terminalId: string,
  arguments_: readonly string[],
): RegisteredProcessResourceLaunchRequest =>
  request(arguments_, {
    environment: terminalEnvironment(),
    interactiveTerminal: terminalIdentity(terminalId),
    limits: terminalLimits,
    owner: {
      kind: "interactive-terminal",
      terminalId,
      workspaceId: "workspace_native_terminal",
    },
    repositoryAuthority: terminalRepositoryAuthority(),
    selectedTier: "local_user_interactive_terminal",
    streamLimits: terminalStreamLimits,
  });

export const exactManagerRequest = (
  target: DarwinVouchedTargetExpectation,
  arguments_: readonly string[],
): ProcessResourceLaunchRequest => ({
  ...managerRequest(arguments_),
  executable: target.executablePath,
  owner: {
    commandId: `command_g2_${target.adapter}`,
    kind: target.adapter === "codex" ? "codex-probe" : "git-inspection",
  },
  standardInput: "ignore",
});

export const launchBody = (input: RegisteredProcessResourceLaunchRequest) => ({
  arguments_: input.arguments_,
  environment: Object.fromEntries(
    Object.entries(input.environment).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  ),
  executable: input.executable,
  ...(input.interactiveTerminal === undefined
    ? {}
    : { interactiveTerminal: input.interactiveTerminal }),
  limits: input.limits,
  selectedTier: input.selectedTier,
  standardInput: input.standardInput,
  streamLimits: input.streamLimits,
  targetTriple: "darwin-arm64" as const,
  workingDirectory: input.workingDirectory,
});

export const collectText = (
  stream: Stream.Stream<Uint8Array, NodeRuntimeError>,
) =>
  Stream.runCollect(stream).pipe(
    Effect.map((chunks) => Buffer.concat([...chunks]).toString("utf8")),
  );

export const waitForActiveCount = Effect.fn(
  "DarwinNativeHostTest.waitForActiveCount",
)(function* (manager: ProcessResourceManagerService, expected: number) {
  const deadline = (yield* Clock.currentTimeMillis) + fixtureWaitMilliseconds;
  const poll = (): Effect.Effect<void, NodeRuntimeError> =>
    Effect.gen(function* () {
      if ((yield* manager.activeCount) === expected) return;
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The native manager missed its active-count deadline.",
          ),
        );
      }
      yield* Effect.sleep(fixturePollInterval);
      return yield* poll();
    });
  return yield* poll();
});

export const terminateManaged = (process_: ManagedProcess) =>
  process_.control === "process"
    ? process_.terminate
    : Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The Darwin process fixture exposed an unexpected Terminal authority.",
        ),
      );

export const waitForSettledSnapshot = Effect.fn(
  "DarwinNativeHostTest.waitForSettledSnapshot",
)(function* (process_: ManagedProcess) {
  const deadline = (yield* Clock.currentTimeMillis) + fixtureWaitMilliseconds;
  const poll = (): Effect.Effect<ManagedProcessSnapshot, NodeRuntimeError> =>
    Effect.gen(function* () {
      const snapshot = yield* process_.latestSnapshot;
      if (snapshot.cleanup.state !== "active") return snapshot;
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The native manager missed its settlement deadline.",
          ),
        );
      }
      yield* Effect.sleep(fixturePollInterval);
      return yield* poll();
    });
  return yield* poll();
});

export const waitForTargetProcessCount = Effect.fn(
  "DarwinNativeHostTest.waitForTargetProcessCount",
)(function* (process_: ManagedProcess, expected: number) {
  const deadline = (yield* Clock.currentTimeMillis) + fixtureWaitMilliseconds;
  const poll = (): Effect.Effect<ManagedProcessSnapshot, NodeRuntimeError> =>
    Effect.gen(function* () {
      const snapshot = yield* process_.latestSnapshot;
      if (
        snapshot.target.processCount.state === "available" &&
        snapshot.target.processCount.value === expected
      ) {
        return snapshot;
      }
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        return yield* Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The native host did not identity-bind the expected descendants.",
          ),
        );
      }
      yield* Effect.sleep(fixturePollInterval);
      return yield* poll();
    });
  return yield* poll();
});

export const withinTestDeadline = <TValue, TError, TRequirements>(
  label: string,
  effect: Effect.Effect<TValue, TError, TRequirements>,
): Effect.Effect<TValue, NodeRuntimeError | TError, TRequirements> =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            `The native-host ${label} evidence missed its deadline.`,
          ),
        ),
    }),
  );

export const fileExists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

export const pidExists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

export const stopFixturePid = Effect.fn("DarwinNativeHostTest.stopFixturePid")(
  function* (pid: number) {
    if (!pidExists(pid)) return;
    process.kill(pid, "SIGTERM");
    const stopped = yield* Effect.result(waitFor(() => !pidExists(pid)));
    if (stopped._tag === "Failure" && pidExists(pid)) {
      process.kill(pid, "SIGKILL");
      yield* waitFor(() => !pidExists(pid));
    }
  },
);

export const adapterLayer = () =>
  nativeProcessHostAdapterLayer({
    artifact: fixture.artifact,
    bootstrap: makePosixNativeProcessHostBootstrap({
      targets: [fixture.target],
    }),
  });

/** The adapter, with the fixture target vouched as a terminal target. */
export const terminalTargetLayer = () =>
  nativeProcessHostAdapterLayer({
    artifact: fixture.artifact,
    bootstrap: makePosixNativeProcessHostBootstrap({
      targets: [
        {
          ...fixture.target,
          adapter: "terminal",
          ownerKinds: ["interactive-terminal"],
        },
      ],
    }),
  });

export const managerLayer = () =>
  ProcessResourceManager.configuredNativeLayer({
    artifact: fixture.artifact,
    bootstrap: makePosixNativeProcessHostBootstrap({
      targets: [fixture.target],
    }),
  });

export const managerLayerFor = (
  targets: readonly DarwinVouchedTargetExpectation[],
) =>
  ProcessResourceManager.configuredNativeLayer({
    artifact: fixture.artifact,
    bootstrap: makePosixNativeProcessHostBootstrap({ targets }),
  });

export const terminalManagerLayer = () =>
  managerLayerFor([fixture.terminalTarget]);

export const directChildPids = async (
  parentPid: number,
): Promise<readonly number[]> => {
  const { stdout } = await execFilePromise("/bin/ps", ["-axo", "pid=,ppid="]);
  return stdout
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/u).map(Number))
    .filter((entry) => entry[1] === parentPid)
    .map((entry) => entry[0])
    .filter((pid): pid is number => pid !== undefined);
};

export const executablePids = async (
  executablePaths: readonly string[],
): Promise<readonly number[]> => {
  const { stdout } = await execFilePromise("/bin/ps", [
    "-axo",
    "pid=,command=",
  ]);
  return stdout
    .trim()
    .split("\n")
    .map((line) => /^(\d+)\s+(.+)$/u.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .filter((match) =>
      executablePaths.some(
        (path) => match[2] === path || match[2]?.startsWith(`${path} `),
      ),
    )
    .map((match) => Number(match[1]));
};

export const codexFixtureTarget = (): DarwinVouchedTargetExpectation => ({
  ...fixture.target,
  adapter: "codex",
  ownerKinds: ["codex-probe", "codex-session"],
});

export const executableOnPath = async (basename: string): Promise<string> => {
  const candidates = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((directory) => directory !== "")
    .map((directory) => join(directory, basename));
  const resolved = await Promise.all(
    candidates.map(async (candidate) => {
      try {
        await access(candidate, constants.X_OK);
        return await realpath(candidate);
      } catch {
        return;
      }
    }),
  );
  const executable = resolved.find((candidate) => candidate !== undefined);
  if (executable !== undefined) return executable;
  throw new Error(`The ${basename} executable is unavailable for G2 evidence.`);
};

export const exactCodexExecutable = async (): Promise<string> => {
  if (g2CodexExecutableInput === undefined) return executableOnPath("codex");
  if (
    !isAbsolute(g2CodexExecutableInput) ||
    Buffer.byteLength(g2CodexExecutableInput, "utf8") >
      maximumG2ExecutablePathBytes
  ) {
    throw new TypeError(
      "The Codex executable path is invalid for G2 evidence.",
    );
  }
  try {
    await access(g2CodexExecutableInput, constants.X_OK);
    return await realpath(g2CodexExecutableInput);
  } catch {
    throw new Error("The codex executable is unavailable for G2 evidence.");
  }
};

export const exactTarget = async (
  adapter: "codex" | "git",
  executablePath: string,
): Promise<DarwinVouchedTargetExpectation> => ({
  adapter,
  adapterVersion: "g2-exact-version-query",
  executablePath,
  ownerKinds:
    adapter === "codex" ? ["codex-probe", "codex-session"] : ["git-inspection"],
  sandboxPolicyRevision: "adr-009-g2-evidence-v1",
  sha256: await digest(executablePath),
  vouchPolicyRevision: "adr-009-g2-v1",
});

/**
 * Hang guard for the fixture build: four native binaries from about 19
 * sequential child processes. It takes about 2.4 s on a healthy hosted macOS
 * runner and about 6 s on a slow one, where it also crossed Vitest's 10 s hook
 * default (8 December 2026). Ten times the slow case, per the testing guide.
 */
const FIXTURE_BUILD_TIMEOUT_MS = 60_000;

beforeAll(async () => {
  if (supportsDarwinHost) fixture = await buildFixture();
}, FIXTURE_BUILD_TIMEOUT_MS);

/**
 * A failed test can leave its host or an escaped descendant running: the host
 * outlives its Node while a descendant lives. Kill whatever still runs from
 * the fixture directory before it goes.
 */
const killFixtureProcesses = async (root: string): Promise<void> => {
  const { stdout } = await execFilePromise("/bin/ps", [
    "-axo",
    "pid=,command=",
  ]);
  stdout
    .split("\n")
    .filter((line) => line.includes(root))
    .forEach((line) => {
      try {
        process.kill(Number.parseInt(line.trim(), 10), "SIGKILL");
      } catch {
        // The process ended on its own.
      }
    });
};

afterAll(async () => {
  if (fixture !== undefined) {
    await killFixtureProcesses(fixture.root);
    await rm(fixture.root, { force: true, recursive: true });
  }
});
