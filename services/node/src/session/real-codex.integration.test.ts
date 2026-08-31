import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  integrationApplyCodexResultSchema,
  integrationPlanCodexResultSchema,
  integrationStatusCodexResultSchema,
  receiptGetResultSchema,
  sessionEventsListResultSchema,
  sessionShowResultSchema,
  turnShowResultSchema,
} from "@maiaos/protocol";
import { connectLocalNode } from "@maiaos/sdk/node";
import * as Predicate from "effect/Predicate";
import { afterEach, expect, it } from "vitest";

import {
  removeSessionActivationBarrier,
  waitForSessionActivationBarrier,
  waitForSessionTurnBarrier,
} from "./testing/activation-waiter.js";
import {
  BUILT_SESSION_NODE_BIN_PATH,
  crashBuiltSessionNode,
  createOwnedBuiltSessionRoot,
  describeStrongBuiltSession,
  describeTurnSourceCandidateBuiltSession,
  parseBuiltSessionResult,
  runBuiltSessionCli,
  runBuiltSessionCliAsync,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "./testing/built-session-node.js";
import { createBuiltIdleSession } from "./testing/session-fixture.js";

const REAL_CODEX_EXECUTABLE = process.env.MAIA_REAL_CODEX_EXECUTABLE;
const REAL_CODEX_SHA256 = process.env.MAIA_REAL_CODEX_SHA256;
const REAL_CODEX_VERSION = process.env.MAIA_REAL_CODEX_VERSION;
const REAL_CODEX_TURN_DEADLINE_MS = 120_000;
const TURN_COMMAND_ID = "command_real_codex_turn";
const TURN_PROMPT =
  "Reply with exactly MAIA_REAL_CODEX_OK and do not use tools.";
const CODING_EVIDENCE_ENABLED =
  process.env.MAIA_REAL_CODEX_CODING_EVIDENCE === "1";
const CODING_COMMAND_ID = "command_real_codex_coding_turn";
const CODING_FILE_NAME = "MAIA_BOUNDED_TASK.txt";
const CODING_FILE_CONTENT = "MAIA_BOUNDED_TASK_OK\n";
const CODING_RESPONSE = "MAIA_BOUNDED_TASK_OK";
const CODING_PROMPT =
  "Create a new file named MAIA_BOUNDED_TASK.txt in the repository root containing exactly MAIA_BOUNDED_TASK_OK followed by one newline. Do not modify any other file. Run /usr/bin/git diff --check, then reply exactly MAIA_BOUNDED_TASK_OK.";
const MCP_LIST_MAX_BYTES = 256 * 1024;
const MCP_LIST_DEADLINE_MS = 8000;
const EVIDENCE_RUN_ID = randomUUID();
const REAL_CODEX_EVIDENCE_PATH =
  process.env.MAIA_REAL_CODEX_EVIDENCE_PATH ??
  join(tmpdir(), `maia-real-codex-evidence-${EVIDENCE_RUN_ID}.json`);
const REAL_CODEX_LIFECYCLE_EVIDENCE_PATH =
  process.env.MAIA_REAL_CODEX_LIFECYCLE_EVIDENCE_PATH ??
  join(tmpdir(), `maia-real-codex-lifecycle-evidence-${EVIDENCE_RUN_ID}.json`);
const REAL_CODEX_EVIDENCE_ARTIFACT_DIRECTORY =
  process.env.MAIA_REAL_CODEX_EVIDENCE_ARTIFACT_DIRECTORY === undefined
    ? undefined
    : resolve(process.env.MAIA_REAL_CODEX_EVIDENCE_ARTIFACT_DIRECTORY);
const BUILT_SESSION_NODE_RELEASE_MANIFEST_PATH = join(
  dirname(BUILT_SESSION_NODE_BIN_PATH),
  "maia-node.release.json",
);
const STATUS_LOAD_REQUESTS = 16;
const PROCESS_TABLE_MAX_BYTES = 1024 * 1024;
const F1_MISSING_RELEASE_EVIDENCE = [
  "macos-hardened-runtime-helper-signature",
  "npm-clean-install-boundary",
  "npm-node-package-closure",
  "npm-node-tarball-integrity",
  "npm-registry-provenance",
] as const;
const F1_NATIVE_MISSING_RELEASE_EVIDENCE = [
  "macos-hardened-runtime-helper-signature",
] as const;
const OFFICIAL_CODEX_AUTHORITY =
  "Developer ID Application: OpenAI OpCo, LLC (2DC432GLL2)";
const OFFICIAL_CODEX_IDENTIFIER = "codex";
const OFFICIAL_CODEX_TEAM_IDENTIFIER = "2DC432GLL2";
const CODEX_INVENTORY_ENVIRONMENT_KEYS = [
  "CODEX_HOME",
  "HOME",
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "PATH",
  "TMPDIR",
  "USER",
] as const;
const REDACTION_EVIDENCE = {
  accountConfigurationRetained: false,
  credentialsRetained: false,
  promptRetained: false,
  rawLogsRetained: false,
  responseRetained: false,
} as const;
const UNAVAILABLE_MEASUREMENTS = {
  ioBytes: { reason: "not_exposed_by_bounded_harness", state: "unavailable" },
  peakRssBytes: {
    reason: "not_exposed_by_bounded_harness",
    state: "unavailable",
  },
  survivorCleanup: {
    reason: "macos_cooperative_tier",
    state: "unavailable",
  },
} as const;
const sentinels = new Set<ReturnType<typeof spawn>>();

type ProcessSample = {
  readonly cpuTime: string;
  readonly executable: string;
  readonly fileDescriptors:
    | { readonly reason: "not_exposed"; readonly state: "unavailable" }
    | { readonly state: "available"; readonly value: number };
  readonly parentProcessId: number;
  readonly processGroupId: number;
  readonly processId: number;
  readonly rssBytes: number;
};

type ProcessRow = Omit<ProcessSample, "fileDescriptors" | "rssBytes"> & {
  readonly rssKilobytes: number;
};

type RuntimeBinding = {
  readonly runtimeSessionId: string;
  readonly runtimeThreadId: string;
};

type ConfiguredCodex = {
  readonly executable: string;
  readonly sha256: string;
  readonly version: string;
};

type RedactedTurnAudit = {
  readonly redactedFailureReason: string;
  readonly state: string;
};

const elapsed = async <TValue>(operation: () => Promise<TValue>) => {
  const startedAt = process.hrtime.bigint();
  const value = await operation();
  return {
    milliseconds: Number(process.hrtime.bigint() - startedAt) / 1_000_000,
    value,
  };
};

const commandOutput = (executable: string, arguments_: readonly string[]) => {
  const output = spawnSync(executable, arguments_, {
    encoding: "utf8",
    maxBuffer: PROCESS_TABLE_MAX_BYTES,
  });
  return output.error === undefined &&
    output.signal === null &&
    output.status === 0
    ? output.stdout.trim()
    : undefined;
};

const commandEvidence = (executable: string, arguments_: readonly string[]) => {
  const value = commandOutput(executable, arguments_);
  return value === undefined
    ? { reason: "command_failed", state: "unavailable" as const }
    : { state: "available" as const, value };
};

const commandDiagnostic = (
  executable: string,
  arguments_: readonly string[],
) => {
  const output = spawnSync(executable, arguments_, {
    encoding: "utf8",
    maxBuffer: PROCESS_TABLE_MAX_BYTES,
  });
  return {
    code: output.status,
    signal: output.signal,
    text: `${output.stdout}${output.stderr}`.trim(),
  };
};

const runEvidenceGit = (
  repositoryPath: string,
  arguments_: readonly string[],
): { readonly status: number; readonly stdout: string } => {
  const result = spawnSync(
    "/usr/bin/git",
    [
      "-C",
      repositoryPath,
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...arguments_,
    ],
    {
      encoding: "utf8",
      env: {
        ["GIT_CONFIG_GLOBAL"]: "/dev/null",
        ["GIT_CONFIG_NOSYSTEM"]: "1",
        ["LANG"]: "C",
        ["PATH"]: "/usr/bin:/bin:/usr/sbin:/sbin",
      },
      maxBuffer: PROCESS_TABLE_MAX_BYTES,
      timeout: 8000,
    },
  );
  if (result.error !== undefined || result.signal !== null) {
    throw result.error ?? new Error("The evidence Git process failed.");
  }
  return { status: result.status ?? -1, stdout: result.stdout };
};

const captureCodingDiff = async (repositoryPath: string) => {
  const filePath = join(repositoryPath, CODING_FILE_NAME);
  const [bytes, metadata] = await Promise.all([
    readFile(filePath),
    lstat(filePath),
  ]);
  expect(metadata.isFile()).toBe(true);
  expect(metadata.isSymbolicLink()).toBe(false);
  expect(bytes.equals(Buffer.from(CODING_FILE_CONTENT))).toBe(true);
  expect(
    runEvidenceGit(repositoryPath, [
      "add",
      "--intent-to-add",
      "--",
      CODING_FILE_NAME,
    ]).status,
  ).toBe(0);
  expect(runEvidenceGit(repositoryPath, ["diff", "--check"]).status).toBe(0);
  const diff = runEvidenceGit(repositoryPath, [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--",
    CODING_FILE_NAME,
  ]);
  expect(diff.status).toBe(0);
  const status = runEvidenceGit(repositoryPath, [
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
  ]);
  expect(status.status).toBe(0);
  expect(status.stdout.trim().split("\n")).toHaveLength(1);
  expect(status.stdout).toContain(CODING_FILE_NAME);
  return {
    diffBytes: Buffer.byteLength(diff.stdout, "utf8"),
    diffSha256: createHash("sha256").update(diff.stdout).digest("hex"),
    fileBytes: bytes.byteLength,
    fileName: CODING_FILE_NAME,
    fileSha256: createHash("sha256").update(bytes).digest("hex"),
    gitDiffCheck: "passed" as const,
    statusBytes: Buffer.byteLength(status.stdout, "utf8"),
  };
};

const diagnosticValues = (text: string, prefix: string): readonly string[] =>
  text
    .split("\n")
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length));

const codexSignatureEvidence = (executable: string) => {
  const codesign = commandDiagnostic("/usr/bin/codesign", [
    "--display",
    "--verbose=4",
    executable,
  ]);
  const verification = commandDiagnostic("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    executable,
  ]);
  const spctl = commandDiagnostic("/usr/sbin/spctl", [
    "--assess",
    "--type",
    "execute",
    "--verbose=4",
    executable,
  ]);
  return {
    authorities: diagnosticValues(codesign.text, "Authority="),
    codesign: { code: codesign.code, signal: codesign.signal },
    identifiers: diagnosticValues(codesign.text, "Identifier="),
    spctl: { code: spctl.code, signal: spctl.signal },
    teamIdentifiers: diagnosticValues(codesign.text, "TeamIdentifier="),
    verification: { code: verification.code, signal: verification.signal },
  };
};

const processTable = (): readonly ProcessRow[] => {
  const output = commandOutput("/bin/ps", [
    "-axo",
    "pid=,ppid=,pgid=,rss=,time=,comm=",
  ]);
  if (output === undefined) {
    throw new Error("The process table is unavailable.");
  }
  return output
    .split("\n")
    .map((line): ProcessRow | undefined => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/u.exec(
        line,
      );
      if (match === null) return;
      const [, pid, ppid, pgid, rss, cpuTime, executable] = match;
      if (
        pid === undefined ||
        ppid === undefined ||
        pgid === undefined ||
        rss === undefined ||
        cpuTime === undefined ||
        executable === undefined
      ) {
        return;
      }
      return {
        cpuTime,
        executable,
        parentProcessId: Number(ppid),
        processGroupId: Number(pgid),
        processId: Number(pid),
        rssKilobytes: Number(rss),
      };
    })
    .filter((row): row is ProcessRow => row !== undefined);
};

const fileDescriptorCount = (
  processId: number,
): ProcessSample["fileDescriptors"] => {
  const output = commandOutput("/usr/sbin/lsof", [
    "-n",
    "-P",
    "-p",
    String(processId),
  ]);
  return output === undefined
    ? { reason: "not_exposed", state: "unavailable" }
    : {
        state: "available",
        value: Math.max(0, output.split("\n").length - 1),
      };
};

const collectDescendantIds = (
  rows: readonly ProcessRow[],
  descendants: ReadonlySet<number>,
): ReadonlySet<number> => {
  const discovered = rows
    .filter(
      (row) =>
        descendants.has(row.parentProcessId) && !descendants.has(row.processId),
    )
    .map(({ processId }) => processId);
  return discovered.length === 0
    ? descendants
    : collectDescendantIds(rows, new Set([...descendants, ...discovered]));
};

const descendantSamples = (rootProcessId: number): readonly ProcessSample[] => {
  const rows = processTable();
  const descendants = collectDescendantIds(rows, new Set([rootProcessId]));
  return rows
    .filter(
      (row) =>
        row.processId !== rootProcessId && descendants.has(row.processId),
    )
    .map((row) => ({
      cpuTime: row.cpuTime,
      executable: basename(row.executable),
      fileDescriptors: fileDescriptorCount(row.processId),
      parentProcessId: row.parentProcessId,
      processGroupId: row.processGroupId,
      processId: row.processId,
      rssBytes: row.rssKilobytes * 1024,
    }));
};

const processIds = (): ReadonlySet<number> =>
  new Set(processTable().map(({ processId }) => processId));

const processExists = (processId: number): boolean => {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
};

const runtimeBinding = (
  runtimeDirectory: string,
  sessionId: string,
): RuntimeBinding => {
  const database = new DatabaseSync(join(runtimeDirectory, "maia.sqlite"), {
    readOnly: true,
  });
  try {
    const row = database
      .prepare(
        `SELECT runtime_session_id AS runtimeSessionId,
          runtime_thread_id AS runtimeThreadId
          FROM session_runtime_activations WHERE session_id = ?`,
      )
      .get(sessionId);
    if (
      !Predicate.isObject(row) ||
      typeof row.runtimeSessionId !== "string" ||
      typeof row.runtimeThreadId !== "string"
    ) {
      throw new TypeError("The durable Codex runtime binding is invalid.");
    }
    return {
      runtimeSessionId: row.runtimeSessionId,
      runtimeThreadId: row.runtimeThreadId,
    };
  } finally {
    database.close();
  }
};

const artifactIdentity = async (path: string) => {
  const [bytes, metadata] = await Promise.all([readFile(path), stat(path)]);
  return {
    name: basename(path),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sizeBytes: metadata.size,
  };
};

const bindingDigest = (binding: RuntimeBinding): string =>
  createHash("sha256")
    .update(JSON.stringify([binding.runtimeSessionId, binding.runtimeThreadId]))
    .digest("hex");

const hostEvidence = () => ({
  architecture: commandEvidence("/usr/bin/uname", ["-m"]),
  hardware: {
    cpuBrand: commandEvidence("/usr/sbin/sysctl", [
      "-n",
      "machdep.cpu.brand_string",
    ]),
    logicalCpuCount: commandEvidence("/usr/sbin/sysctl", [
      "-n",
      "hw.logicalcpu",
    ]),
    memoryBytes: commandEvidence("/usr/sbin/sysctl", ["-n", "hw.memsize"]),
    model: commandEvidence("/usr/sbin/sysctl", ["-n", "hw.model"]),
    physicalCpuCount: commandEvidence("/usr/sbin/sysctl", [
      "-n",
      "hw.physicalcpu",
    ]),
  },
  node: process.version,
  os: commandEvidence("/usr/bin/sw_vers", []),
});

const codexEvidence = async (codex: ConfiguredCodex) => ({
  executable: await artifactIdentity(codex.executable),
  signature: codexSignatureEvidence(codex.executable),
  version: codex.version,
});

const writeEvidence = async (
  evidence: unknown,
  path = REAL_CODEX_EVIDENCE_PATH,
): Promise<void> => {
  await writeFile(path, `${JSON.stringify(evidence, undefined, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
};

const waitForProcessesAbsent = async (
  processIds_: readonly number[],
  deadlineMilliseconds = 8000,
): Promise<void> => {
  const deadline = Date.now() + deadlineMilliseconds;
  const inspect = async (): Promise<void> => {
    const survivors = processIds_.filter(processExists);
    if (survivors.length === 0) return;
    if (Date.now() >= deadline) {
      throw new Error("Known Codex process identities survived cleanup.");
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 25);
    });
    await inspect();
  };
  await inspect();
};

const requireChildProcessId = (processId: number | undefined): number => {
  if (processId === undefined) throw new Error("The child PID is unavailable.");
  return processId;
};

const stopSentinel = async (
  sentinel: ReturnType<typeof spawn>,
): Promise<void> => {
  if (sentinel.exitCode !== null || sentinel.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    sentinel.once("exit", () => {
      resolve();
    });
    sentinel.kill("SIGTERM");
  });
};

const assertStatusReady = (output: {
  readonly code: null | number;
  readonly stderr: string;
  readonly stdout: string;
}): void => {
  expect(output.code, output.stderr).toBe(0);
  const statusJson = JSON.parse(output.stdout) as {
    readonly result?: { readonly node?: unknown };
  };
  expect(statusJson).toMatchObject({
    ok: true,
    result: { command: "status", lifecycle: "ready" },
  });
  expect(statusJson.result?.node).toBeUndefined();
};

const activationDiagnostic = async (
  node: Parameters<typeof runBuiltSessionCli>[0],
  sessionId: string,
): Promise<Record<string, unknown>> => {
  const [shown, events] = await Promise.all([
    runBuiltSessionCli(node, ["session", "show", sessionId, "--json"]),
    runBuiltSessionCli(node, [
      "session",
      "events",
      sessionId,
      "--limit",
      "16",
      "--json",
    ]),
  ]);
  return {
    events: events.code === 0 ? parseBuiltSessionResult(events.stdout) : events,
    nodeStderr: node.readStderr().slice(-65_536),
    shown: shown.code === 0 ? parseBuiltSessionResult(shown.stdout) : shown,
  };
};

const statusLoad = (node: Parameters<typeof runBuiltSessionCliAsync>[0]) =>
  Promise.all(
    Array.from({ length: STATUS_LOAD_REQUESTS }, () =>
      elapsed(() => runBuiltSessionCliAsync(node, ["status", "--json"])),
    ),
  );

const percentile = (samples: readonly number[], proportion: number): number => {
  const sorted = samples.toSorted((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * proportion) - 1),
  );
  return sorted[index] ?? 0;
};

const executedArtifactPaths = (
  node: Parameters<typeof runBuiltSessionCli>[0],
): readonly string[] => [
  node.nodeBinPath,
  node.cliBinPath,
  join(dirname(node.nodeBinPath), "maia-process-host-darwin-arm64"),
];

const retainExecutedArtifacts = async (
  node: Parameters<typeof runBuiltSessionCli>[0],
): Promise<void> => {
  if (REAL_CODEX_EVIDENCE_ARTIFACT_DIRECTORY === undefined) return;
  const expectedDirectory = resolve(
    dirname(REAL_CODEX_EVIDENCE_PATH),
    "real-codex-v2-artifacts",
  );
  if (REAL_CODEX_EVIDENCE_ARTIFACT_DIRECTORY !== expectedDirectory) {
    throw new Error("The real Codex artifact staging path is invalid.");
  }
  await mkdir(expectedDirectory, { mode: 0o700, recursive: true });
  await Promise.all(
    executedArtifactPaths(node).map(async (source) => {
      const destination = join(expectedDirectory, basename(source));
      await copyFile(source, destination);
      await chmod(destination, 0o600);
    }),
  );
};

const artifactSet = async (node: Parameters<typeof runBuiltSessionCli>[0]) => {
  await retainExecutedArtifacts(node);
  return Promise.all(executedArtifactPaths(node).map(artifactIdentity));
};

const assertReferenceRuntime = (): void => {
  expect(process.version).toBe("v24.19.0");
  expect(process.platform).toBe("darwin");
  expect(process.arch).toBe("arm64");
};

const realCodexConfigured =
  REAL_CODEX_EXECUTABLE !== undefined &&
  REAL_CODEX_SHA256 !== undefined &&
  REAL_CODEX_VERSION !== undefined;

const requireTurnId = (stdout: string): string => {
  const value = parseBuiltSessionResult(stdout);
  if (!Predicate.isObject(value) || typeof value.turnId !== "string") {
    throw new TypeError("The real Codex turn result is invalid.");
  }
  return value.turnId;
};

const parseTurnProjectionWithoutContentLeak = (
  value: Record<string, unknown>,
) => {
  try {
    return turnShowResultSchema.parse({
      method: value.method,
      turn: value.turn,
    });
  } catch {
    throw new TypeError("The real Codex turn projection is invalid.");
  }
};

const redactedTurnAudit = (value: unknown): RedactedTurnAudit => {
  const turn = Predicate.isObject(value) ? value.turn : undefined;
  if (!Predicate.isObject(turn) || typeof turn.state !== "string") {
    return { redactedFailureReason: "not_available", state: "unavailable" };
  }
  const reason = turn.failureReason;
  return {
    redactedFailureReason:
      typeof reason === "string" ? reason : "not_available",
    state: turn.state,
  };
};

const requireConfiguredRealCodex = (): ConfiguredCodex => {
  if (
    REAL_CODEX_EXECUTABLE === undefined ||
    REAL_CODEX_SHA256 === undefined ||
    REAL_CODEX_VERSION === undefined
  ) {
    throw new Error("The real Codex test configuration is incomplete.");
  }
  return {
    executable: REAL_CODEX_EXECUTABLE,
    sha256: REAL_CODEX_SHA256,
    version: REAL_CODEX_VERSION,
  };
};

const requireOfficialCodex = async (): Promise<ConfiguredCodex> => {
  const configured = requireConfiguredRealCodex();
  const executable = await realpath(configured.executable);
  const [identity, signature] = await Promise.all([
    artifactIdentity(executable),
    Promise.resolve(codexSignatureEvidence(executable)),
  ]);
  if (
    identity.sha256 !== configured.sha256 ||
    signature.codesign.code !== 0 ||
    signature.verification.code !== 0 ||
    !signature.authorities.includes(OFFICIAL_CODEX_AUTHORITY) ||
    !signature.identifiers.includes(OFFICIAL_CODEX_IDENTIFIER) ||
    !signature.teamIdentifiers.includes(OFFICIAL_CODEX_TEAM_IDENTIFIER)
  ) {
    throw new Error(
      "The configured Codex artifact is not the expected official identity.",
    );
  }
  return { ...configured, executable };
};

const authorizeCodex = async (
  node: Parameters<typeof runBuiltSessionCli>[0],
  commandId: string,
): Promise<string> => {
  const planned = await runBuiltSessionCli(node, [
    "integration",
    "plan",
    "codex",
    "--json",
  ]);
  expect(planned.code, planned.stderr).toBe(0);
  const plan = integrationPlanCodexResultSchema.parse(
    parseBuiltSessionResult(planned.stdout),
  );
  expect(plan.releaseQualified).toBe(false);

  const applied = await runBuiltSessionCli(node, [
    "integration",
    "apply",
    plan.plan.planId,
    "--command-id",
    commandId,
    "--json",
  ]);
  expect(applied.code, applied.stderr).toBe(0);
  const result = integrationApplyCodexResultSchema.parse(
    parseBuiltSessionResult(applied.stdout),
  );
  expect(result).toMatchObject({
    authorization: { state: "active" },
    delivery: "new",
    releaseQualified: false,
  });
  return result.authorization.revision;
};

const assertCodexAuthorization = async (
  node: Parameters<typeof runBuiltSessionCli>[0],
  revision: string,
): Promise<void> => {
  const status = await runBuiltSessionCli(node, [
    "integration",
    "status",
    "codex",
    "--json",
  ]);
  expect(status.code, status.stderr).toBe(0);
  expect(
    integrationStatusCodexResultSchema.parse(
      parseBuiltSessionResult(status.stdout),
    ),
  ).toMatchObject({
    items: [{ authorization: { revision, state: "active" } }],
    releaseQualified: false,
  });
};

const prepareAuthorizedCodex = async (input: {
  readonly codex: ConfiguredCodex;
  readonly commandId: string;
  readonly root: string;
  readonly turnSourceCandidateTestEntries?: true;
}): Promise<{
  readonly authorizationRevision: string;
  readonly codexDisabledMcpServers: readonly string[];
}> => {
  const authorizationNode = await startBuiltSessionNode({
    codexExecutable: input.codex.executable,
    codexExecutableSha256: input.codex.sha256,
    codexExecutableVersion: input.codex.version,
    integrationAuthorization: true,
    root: input.root,
    ...(input.turnSourceCandidateTestEntries === true
      ? { turnSourceCandidateTestEntries: true }
      : {}),
  });
  let authorizationRevision: string;
  try {
    authorizationRevision = await authorizeCodex(
      authorizationNode,
      input.commandId,
    );
  } finally {
    await shutdownBuiltSessionNode(authorizationNode);
  }
  return {
    authorizationRevision,
    codexDisabledMcpServers: configuredMcpServerNames(input.codex.executable),
  };
};

const evidenceIdentity = async (
  codex: ConfiguredCodex,
  node: Parameters<typeof runBuiltSessionCli>[0],
) => ({
  artifacts: await artifactSet(node),
  codex: await codexEvidence(codex),
  commit: commandEvidence("/usr/bin/git", ["rev-parse", "HEAD"]),
  host: hostEvidence(),
  redaction: REDACTION_EVIDENCE,
  unavailableMeasurements: UNAVAILABLE_MEASUREMENTS,
});

const writeIncompleteTurnEvidence = async (
  codex: ConfiguredCodex,
  node: Parameters<typeof runBuiltSessionCli>[0],
  turn: RedactedTurnAudit,
): Promise<void> => {
  await writeEvidence({
    ...(await evidenceIdentity(codex, node)),
    completedAt: new Date().toISOString(),
    modelTurnCount: 1,
    turn,
  });
};

const codexInventoryEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    CODEX_INVENTORY_ENVIRONMENT_KEYS.flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }),
  ),
  ["PATH"]: "/usr/bin:/bin:/usr/sbin:/sbin",
});

const configuredMcpServerNames = (executable: string): readonly string[] => {
  const listed = spawnSync(executable, ["mcp", "list", "--json"], {
    encoding: "utf8",
    env: codexInventoryEnvironment(),
    maxBuffer: MCP_LIST_MAX_BYTES,
    timeout: MCP_LIST_DEADLINE_MS,
  });
  if (
    listed.error !== undefined ||
    listed.signal !== null ||
    listed.status !== 0
  ) {
    throw new Error("The real Codex MCP inventory is unavailable.");
  }
  const value: unknown = JSON.parse(listed.stdout);
  if (
    !Array.isArray(value) ||
    value.some(
      (entry) => !Predicate.isObject(entry) || typeof entry.name !== "string",
    )
  ) {
    throw new TypeError("The real Codex MCP inventory is invalid.");
  }
  return value.map((entry) => String(Reflect.get(entry, "name")));
};

afterEach(async () => {
  await Promise.all([...sentinels].map(stopSentinel));
  sentinels.clear();
});

describeStrongBuiltSession("built real Codex session", () => {
  it.runIf(realCodexConfigured)(
    "resumes the exact durable official thread after active node crash cleanup",
    async () => {
      assertReferenceRuntime();
      const codex = await requireOfficialCodex();
      const root = await createOwnedBuiltSessionRoot();
      const { authorizationRevision, codexDisabledMcpServers } =
        await prepareAuthorizedCodex({
          codex,
          commandId: "command_real_codex_crash_authorize",
          root,
        });
      const sentinel = spawn("/bin/sleep", ["180"], { stdio: "ignore" });
      sentinels.add(sentinel);
      const sentinelProcessId = requireChildProcessId(sentinel.pid);
      const startedAt = new Date().toISOString();
      const nodeStartup = await elapsed(() =>
        startBuiltSessionNode({
          activationBarrier: true,
          codexCleanupBarrier: true,
          codexDisabledMcpServers,
          codexExecutable: codex.executable,
          codexExecutableSha256: codex.sha256,
          codexExecutableVersion: codex.version,
          integrationAuthorization: true,
          root,
        }),
      );
      const node = nodeStartup.value;
      await assertCodexAuthorization(node, authorizationRevision);
      const nodeProcessId = requireChildProcessId(node.child.pid);
      const probe = await elapsed(() =>
        runBuiltSessionCli(node, ["runtime", "probe", "codex", "--json"]),
      );
      expect(probe.value.code, probe.value.stderr).toBe(0);
      expect(parseBuiltSessionResult(probe.value.stdout)).toMatchObject({
        executableVersion: codex.version,
        status: "ready",
      });
      const { sessionId } = await createBuiltIdleSession(
        node,
        "command_real_codex_crash",
        "repository-real-codex-crash",
      );
      const activationStartedAt = process.hrtime.bigint();
      const started = await runBuiltSessionCli(node, [
        "session",
        "start",
        sessionId,
        "--expected-revision",
        "1",
        "--command-id",
        "command_real_codex_crash_start",
        "--json",
      ]);
      expect(started.code, started.stderr).toBe(0);
      await waitForSessionActivationBarrier(node, sessionId);
      const activationMilliseconds =
        Number(process.hrtime.bigint() - activationStartedAt) / 1_000_000;
      await removeSessionActivationBarrier(node, sessionId);
      const initialBinding = runtimeBinding(node.runtimeDirectory, sessionId);
      const beforeCrash = descendantSamples(nodeProcessId);
      expect(beforeCrash.some(({ executable }) => executable === "codex")).toBe(
        true,
      );
      const knownProcessIds = beforeCrash.map(({ processId }) => processId);

      const crashCleanupStartedAt = process.hrtime.bigint();
      expect(await crashBuiltSessionNode(node)).toBeNull();
      await waitForProcessesAbsent(knownProcessIds);
      const crashCleanupMilliseconds =
        Number(process.hrtime.bigint() - crashCleanupStartedAt) / 1_000_000;
      expect(processExists(sentinelProcessId)).toBe(true);

      const restartStartedAt = process.hrtime.bigint();
      const restarted = await startBuiltSessionNode({
        activationBarrier: true,
        codexCleanupBarrier: true,
        codexDisabledMcpServers,
        codexExecutable: codex.executable,
        codexExecutableSha256: codex.sha256,
        codexExecutableVersion: codex.version,
        integrationAuthorization: true,
        root,
      });
      await assertCodexAuthorization(restarted, authorizationRevision);
      await waitForSessionActivationBarrier(restarted, sessionId);
      const restartAndResumeMilliseconds =
        Number(process.hrtime.bigint() - restartStartedAt) / 1_000_000;
      const resumedBinding = runtimeBinding(
        restarted.runtimeDirectory,
        sessionId,
      );
      expect(resumedBinding).toEqual(initialBinding);
      const shown = await runBuiltSessionCli(restarted, [
        "session",
        "show",
        sessionId,
        "--json",
      ]);
      expect(shown.code, shown.stderr).toBe(0);
      expect(parseBuiltSessionResult(shown.stdout)).toMatchObject({
        session: { state: "running" },
      });
      const events = await runBuiltSessionCli(restarted, [
        "session",
        "events",
        sessionId,
        "--limit",
        "16",
        "--json",
      ]);
      expect(events.code, events.stderr).toBe(0);
      const eventTypes = sessionEventsListResultSchema
        .parse(parseBuiltSessionResult(events.stdout))
        .items.map(({ eventType }) => eventType);
      expect(eventTypes).toEqual([
        "session.created",
        "session.start.requested",
        "session.runtime.started",
        "session.runtime.recovery.requested",
        "session.runtime.resumed",
      ]);
      const restartedProcessId = requireChildProcessId(restarted.child.pid);
      const afterResume = descendantSamples(restartedProcessId);
      const resumedKnownProcessIds = afterResume.map(
        ({ processId }) => processId,
      );
      expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
      await waitForProcessesAbsent(resumedKnownProcessIds);
      expect(processExists(sentinelProcessId)).toBe(true);
      const runtimeEntries = await readdir(restarted.runtimeDirectory);
      expect(
        runtimeEntries.filter((entry) => entry.startsWith("codex-cleanup-")),
      ).toHaveLength(2);
      const releaseManifest = JSON.parse(
        await readFile(BUILT_SESSION_NODE_RELEASE_MANIFEST_PATH, "utf8"),
      ) as unknown;
      expect(releaseManifest).toMatchObject({
        release: {
          missingEvidence: F1_MISSING_RELEASE_EVIDENCE,
          qualified: false,
        },
      });
      await writeEvidence(
        {
          ...(await evidenceIdentity(codex, node)),
          authorizationRestartVerified: true,
          authorizationRevision,
          completedAt: new Date().toISOString(),
          eventTypes,
          modelTurnCount: 0,
          processEvidence: {
            afterResume,
            beforeCrash,
            knownCrashSurvivors: knownProcessIds.filter(processExists),
            knownShutdownSurvivors:
              resumedKnownProcessIds.filter(processExists),
            sentinelPreserved: processExists(sentinelProcessId),
            sentinelProcessId,
          },
          release: {
            missingEvidence: F1_MISSING_RELEASE_EVIDENCE,
            qualified: false,
          },
          runtimeBindingSha256: bindingDigest(initialBinding),
          startedAt,
          timingsMilliseconds: {
            activation: activationMilliseconds,
            crashCleanup: crashCleanupMilliseconds,
            nodeStartup: nodeStartup.milliseconds,
            probe: probe.milliseconds,
            restartAndResume: restartAndResumeMilliseconds,
          },
        },
        REAL_CODEX_LIFECYCLE_EVIDENCE_PATH,
      );
      await stopSentinel(sentinel);
      sentinels.delete(sentinel);
    },
    30_000,
  );
});

describeTurnSourceCandidateBuiltSession("built real Codex session turn", () => {
  it.runIf(realCodexConfigured)(
    "binds a digest-pinned runtime to a durable CLI turn and cleans its tree",
    async () => {
      assertReferenceRuntime();
      const codex = await requireOfficialCodex();
      const root = await createOwnedBuiltSessionRoot();
      const { authorizationRevision, codexDisabledMcpServers } =
        await prepareAuthorizedCodex({
          codex,
          commandId: "command_real_codex_turn_authorize",
          root,
          turnSourceCandidateTestEntries: true,
        });
      const sentinel = spawn("/bin/sleep", ["180"], { stdio: "ignore" });
      sentinels.add(sentinel);
      const sentinelProcessId = requireChildProcessId(sentinel.pid);
      const startedAt = new Date().toISOString();
      const nodeStartup = await elapsed(() =>
        startBuiltSessionNode({
          activationBarrier: true,
          codexCleanupBarrier: true,
          codexDisabledMcpServers,
          codexExecutable: codex.executable,
          codexExecutableSha256: codex.sha256,
          codexExecutableVersion: codex.version,
          integrationAuthorization: true,
          root,
          turnBarrier: true,
          turnSourceCandidateTestEntries: true,
        }),
      );
      const node = nodeStartup.value;
      await assertCodexAuthorization(node, authorizationRevision);
      const nodeProcessId = requireChildProcessId(node.child.pid);
      const probed = await elapsed(() =>
        runBuiltSessionCli(node, ["runtime", "probe", "codex", "--json"]),
      );
      expect(probed.value.code, probed.value.stderr).toBe(0);
      expect(parseBuiltSessionResult(probed.value.stdout)).toMatchObject({
        executableVersion: codex.version,
        status: "ready",
      });
      const { sessionId } = await createBuiltIdleSession(
        node,
        "command_real_codex",
        "repository-real-codex",
      );

      const activationStartedAt = process.hrtime.bigint();
      const started = await runBuiltSessionCli(node, [
        "session",
        "start",
        sessionId,
        "--expected-revision",
        "1",
        "--command-id",
        "command_real_codex_start",
        "--json",
      ]);
      expect(started.code, started.stderr).toBe(0);
      try {
        await waitForSessionActivationBarrier(node, sessionId);
      } catch (error) {
        throw new Error(
          JSON.stringify(await activationDiagnostic(node, sessionId)),
          { cause: error },
        );
      }
      const activationMilliseconds =
        Number(process.hrtime.bigint() - activationStartedAt) / 1_000_000;
      await removeSessionActivationBarrier(node, sessionId);
      const activated = await runBuiltSessionCli(node, [
        "session",
        "show",
        sessionId,
        "--json",
      ]);
      expect(activated.code, activated.stderr).toBe(0);
      const activatedResult = parseBuiltSessionResult(activated.stdout);
      if (
        Predicate.isObject(activatedResult) &&
        Predicate.isObject(activatedResult.session) &&
        activatedResult.session.state !== "running"
      ) {
        const diagnosticEvents = await runBuiltSessionCli(node, [
          "session",
          "events",
          sessionId,
          "--limit",
          "16",
          "--json",
        ]);
        const diagnosticLogFile = await readFile(
          join(node.runtimeDirectory, "events.ndjson"),
          "utf8",
        );
        const diagnosticLogs = diagnosticLogFile
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>)
          .filter((record) => {
            const message = record.message;
            return (
              Array.isArray(message) &&
              typeof message[0] === "string" &&
              message[0].startsWith("maia.node.codex_")
            );
          });
        const diagnosticEventResult =
          diagnosticEvents.code === 0 && diagnosticEvents.stdout.trim() !== ""
            ? parseBuiltSessionResult(diagnosticEvents.stdout)
            : {
                code: diagnosticEvents.code,
                stderr: diagnosticEvents.stderr.trim(),
              };
        throw new Error(
          JSON.stringify({
            events: diagnosticEventResult,
            logs: diagnosticLogs,
            nodeExitCode: node.child.exitCode,
            nodeSignalCode: node.child.signalCode,
          }),
        );
      }
      expect(activatedResult).toMatchObject({
        session: { state: "running" },
      });
      const initialBinding = runtimeBinding(node.runtimeDirectory, sessionId);
      const runningSamples = descendantSamples(nodeProcessId);
      expect(
        runningSamples.some(({ executable }) => executable === "codex"),
      ).toBe(true);

      const turnArguments = [
        "turn",
        "send",
        sessionId,
        "--prompt-stdin",
        "--expected-revision",
        "3",
        "--command-id",
        TURN_COMMAND_ID,
        "--json",
      ] as const;
      const turnStartedAt = process.hrtime.bigint();
      const sent = await runBuiltSessionCli(node, turnArguments, TURN_PROMPT);
      expect(sent.code, sent.stderr).toBe(0);
      expect(parseBuiltSessionResult(sent.stdout)).toMatchObject({
        delivery: "new",
        state: "queued",
      });
      const turnId = requireTurnId(sent.stdout);
      const statusesUnderLoad = statusLoad(node);
      try {
        await waitForSessionTurnBarrier(
          node,
          turnId,
          REAL_CODEX_TURN_DEADLINE_MS,
        );
      } catch {
        const audit = await runBuiltSessionCli(node, [
          "turn",
          "show",
          turnId,
          "--json",
        ]);
        const turnAudit =
          audit.code === 0
            ? redactedTurnAudit(parseBuiltSessionResult(audit.stdout))
            : {
                redactedFailureReason: "query_failed",
                state: "unavailable",
              };
        await writeIncompleteTurnEvidence(codex, node, turnAudit);
        throw new Error(
          "The real Codex turn did not complete; redacted durable state was retained.",
        );
      }
      const turnMilliseconds =
        Number(process.hrtime.bigint() - turnStartedAt) / 1_000_000;
      const statusMeasurements = await statusesUnderLoad;
      statusMeasurements.forEach(({ value }) => {
        assertStatusReady(value);
      });

      const shown = await runBuiltSessionCli(node, [
        "turn",
        "show",
        turnId,
        "--include-content",
        "--json",
      ]);
      expect(shown.code, shown.stderr).toBe(0);
      const shownResult = parseBuiltSessionResult(shown.stdout);
      if (!Predicate.isObject(shownResult)) {
        throw new TypeError("The real Codex turn projection is invalid.");
      }
      const parsedTurn = parseTurnProjectionWithoutContentLeak(shownResult);
      if (parsedTurn.turn.state !== "completed") {
        const redactedFailureReason =
          "failureReason" in parsedTurn.turn
            ? parsedTurn.turn.failureReason
            : "not_available";
        await writeIncompleteTurnEvidence(codex, node, {
          redactedFailureReason,
          state: parsedTurn.turn.state,
        });
        throw new TypeError(
          JSON.stringify({
            redactedFailureReason,
            state: parsedTurn.turn.state,
          }),
        );
      }
      expect(parsedTurn.turn.responseText === "MAIA_REAL_CODEX_OK").toBe(true);
      expect(parsedTurn.turn.tokenUsage).toMatchObject({
        totalTokens: expect.any(Number),
      });

      const compact = await runBuiltSessionCli(node, [
        "turn",
        "show",
        turnId,
        "--json",
      ]);
      expect(compact.code, compact.stderr).toBe(0);
      expect(parseBuiltSessionResult(compact.stdout)).toMatchObject({
        contentIncluded: false,
        turn: { responseBytes: 18, state: "completed" },
      });
      const compactEnvelope = JSON.parse(compact.stdout) as unknown;
      const compactResult = Predicate.isObject(compactEnvelope)
        ? compactEnvelope.result
        : undefined;
      const compactBody = Predicate.isObject(compactResult)
        ? compactResult.result
        : undefined;
      const compactTurn = Predicate.isObject(compactBody)
        ? compactBody.turn
        : undefined;
      expect(
        Predicate.isObject(compactTurn) && "responseText" in compactTurn,
      ).toBe(false);

      const replay = await runBuiltSessionCli(node, turnArguments, TURN_PROMPT);
      expect(replay.code, replay.stderr).toBe(0);
      expect(parseBuiltSessionResult(replay.stdout)).toMatchObject({
        delivery: "duplicate",
        turnId,
      });
      const receipt = await runBuiltSessionCli(node, [
        "receipt",
        "show",
        TURN_COMMAND_ID,
        "--json",
      ]);
      expect(receipt.code, receipt.stderr).toBe(0);
      expect(
        receiptGetResultSchema.parse(parseBuiltSessionResult(receipt.stdout)),
      ).toMatchObject({ receipt: { state: "succeeded" } });

      const events = await runBuiltSessionCli(node, [
        "session",
        "events",
        sessionId,
        "--limit",
        "16",
        "--json",
      ]);
      expect(events.code, events.stderr).toBe(0);
      expect(
        sessionEventsListResultSchema
          .parse(parseBuiltSessionResult(events.stdout))
          .items.map(({ eventType }) => eventType),
      ).toEqual([
        "session.created",
        "session.start.requested",
        "session.runtime.started",
        "turn.queued",
        "turn.dispatching",
        "turn.started",
        "turn.completed",
      ]);

      const firstKnownProcessIds = runningSamples.map(
        ({ processId }) => processId,
      );
      expect(await shutdownBuiltSessionNode(node)).toBe(0);
      const afterFirstShutdown = processIds();
      const firstSurvivors = firstKnownProcessIds.filter((processId) =>
        afterFirstShutdown.has(processId),
      );
      expect(firstSurvivors).toEqual([]);
      expect(processExists(sentinelProcessId)).toBe(true);

      const restartStartup = await elapsed(() =>
        startBuiltSessionNode({
          activationBarrier: true,
          codexCleanupBarrier: true,
          codexDisabledMcpServers,
          codexExecutable: codex.executable,
          codexExecutableSha256: codex.sha256,
          codexExecutableVersion: codex.version,
          integrationAuthorization: true,
          root,
          turnSourceCandidateTestEntries: true,
        }),
      );
      const restarted = restartStartup.value;
      await assertCodexAuthorization(restarted, authorizationRevision);
      try {
        await waitForSessionActivationBarrier(restarted, sessionId);
      } catch (error) {
        throw new Error(
          JSON.stringify(await activationDiagnostic(restarted, sessionId)),
          { cause: error },
        );
      }
      const resumedBinding = runtimeBinding(
        restarted.runtimeDirectory,
        sessionId,
      );
      expect(resumedBinding).toEqual(initialBinding);
      const resumed = await runBuiltSessionCli(restarted, [
        "session",
        "show",
        sessionId,
        "--json",
      ]);
      expect(resumed.code, resumed.stderr).toBe(0);
      expect(parseBuiltSessionResult(resumed.stdout)).toMatchObject({
        session: { state: "running" },
      });
      const replayAfterRestart = await runBuiltSessionCli(
        restarted,
        turnArguments,
        TURN_PROMPT,
      );
      expect(replayAfterRestart.code, replayAfterRestart.stderr).toBe(0);
      expect(parseBuiltSessionResult(replayAfterRestart.stdout)).toMatchObject({
        delivery: "duplicate",
        turnId,
      });
      const receiptAfterRestart = await runBuiltSessionCli(restarted, [
        "receipt",
        "show",
        TURN_COMMAND_ID,
        "--json",
      ]);
      expect(receiptAfterRestart.code, receiptAfterRestart.stderr).toBe(0);
      expect(
        receiptGetResultSchema.parse(
          parseBuiltSessionResult(receiptAfterRestart.stdout),
        ),
      ).toMatchObject({ receipt: { state: "succeeded" } });
      const resumedEvents = await runBuiltSessionCli(restarted, [
        "session",
        "events",
        sessionId,
        "--limit",
        "16",
        "--json",
      ]);
      expect(resumedEvents.code, resumedEvents.stderr).toBe(0);
      const eventTypes = sessionEventsListResultSchema
        .parse(parseBuiltSessionResult(resumedEvents.stdout))
        .items.map(({ eventType }) => eventType);
      expect(eventTypes).toEqual([
        "session.created",
        "session.start.requested",
        "session.runtime.started",
        "turn.queued",
        "turn.dispatching",
        "turn.started",
        "turn.completed",
        "session.runtime.recovery.requested",
        "session.runtime.resumed",
      ]);
      const restartedProcessId = requireChildProcessId(restarted.child.pid);
      const resumedSamples = descendantSamples(restartedProcessId);
      expect(
        resumedSamples.some(({ executable }) => executable === "codex"),
      ).toBe(true);
      const secondKnownProcessIds = resumedSamples.map(
        ({ processId }) => processId,
      );
      expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
      const afterSecondShutdown = processIds();
      const secondSurvivors = secondKnownProcessIds.filter((processId) =>
        afterSecondShutdown.has(processId),
      );
      expect(secondSurvivors).toEqual([]);
      expect(processExists(sentinelProcessId)).toBe(true);
      const runtimeEntries = await readdir(restarted.runtimeDirectory);
      expect(
        runtimeEntries.filter((entry) => entry.startsWith("codex-cleanup-")),
      ).toHaveLength(3);

      const releaseManifest = JSON.parse(
        await readFile(BUILT_SESSION_NODE_RELEASE_MANIFEST_PATH, "utf8"),
      ) as unknown;
      expect(releaseManifest).toMatchObject({
        nativeArtifacts: [
          {
            missingReleaseEvidence: F1_NATIVE_MISSING_RELEASE_EVIDENCE,
            releaseQualified: false,
          },
        ],
        release: {
          missingEvidence: F1_MISSING_RELEASE_EVIDENCE,
          qualified: false,
        },
      });
      const statusMilliseconds = statusMeasurements.map(
        ({ milliseconds }) => milliseconds,
      );
      await writeEvidence({
        ...(await evidenceIdentity(codex, node)),
        authorizationRestartVerified: true,
        authorizationRevision,
        completedAt: new Date().toISOString(),
        modelTurnCount: 1,
        processEvidence: {
          firstKnownProcessIds,
          firstSurvivors,
          resumedSamples,
          runningSamples,
          secondKnownProcessIds,
          secondSurvivors,
          sentinelPreserved: processExists(sentinelProcessId),
          sentinelProcessId,
        },
        release: {
          missingEvidence: F1_MISSING_RELEASE_EVIDENCE,
          nativeMissingEvidence: F1_NATIVE_MISSING_RELEASE_EVIDENCE,
          qualified: false,
        },
        runtimeBindingSha256: bindingDigest(initialBinding),
        startedAt,
        timingsMilliseconds: {
          activation: activationMilliseconds,
          nodeStartup: nodeStartup.milliseconds,
          probe: probed.milliseconds,
          restartedNodeStartup: restartStartup.milliseconds,
          statusMaximum: Math.max(...statusMilliseconds),
          statusP50: percentile(statusMilliseconds, 0.5),
          statusP95: percentile(statusMilliseconds, 0.95),
          turn: turnMilliseconds,
        },
        turn: {
          eventTypes,
          redactedFailureReason: "not_applicable",
          responseBytes: 18,
          state: parsedTurn.turn.state,
          tokenUsage: parsedTurn.turn.tokenUsage,
        },
      });
      await stopSentinel(sentinel);
      sentinels.delete(sentinel);
    },
    180_000,
  );
});

const startCodingNode = (
  input: {
    readonly codex: ConfiguredCodex;
    readonly codexDisabledMcpServers: readonly string[];
    readonly root: string;
  },
  options: {
    readonly activationBarrier?: boolean;
    readonly dropMutationResponse?: boolean;
    readonly turnBarrier?: boolean;
  } = {},
) =>
  startBuiltSessionNode({
    ...options,
    codexCleanupBarrier: true,
    codexDisabledMcpServers: input.codexDisabledMcpServers,
    codexExecutable: input.codex.executable,
    codexExecutableSha256: input.codex.sha256,
    codexExecutableVersion: input.codex.version,
    codexWorkspaceWrite: true,
    integrationAuthorization: true,
    root: input.root,
    turnSourceCandidateTestEntries: true,
  });

const waitForActivationOrThrow = async (
  node: Parameters<typeof runBuiltSessionCli>[0],
  sessionId: string,
): Promise<void> => {
  try {
    await waitForSessionActivationBarrier(node, sessionId);
  } catch (error) {
    throw new Error(
      JSON.stringify(await activationDiagnostic(node, sessionId)),
      {
        cause: error,
      },
    );
  }
};

const requireRunningActivation = async (
  node: Parameters<typeof runBuiltSessionCli>[0],
  sessionId: string,
): Promise<void> => {
  const shown = await runBuiltSessionCli(node, [
    "session",
    "show",
    sessionId,
    "--json",
  ]);
  const result =
    shown.code === 0
      ? sessionShowResultSchema.parse(parseBuiltSessionResult(shown.stdout))
      : undefined;
  if (result?.session.state !== "running") {
    throw new Error(
      JSON.stringify(await activationDiagnostic(node, sessionId)),
    );
  }
};

const parseLostMutation = (stderr: string): unknown => {
  const lines = stderr.trim().split("\n");
  const line = lines.at(-1);
  if (line === undefined) throw new Error("The lost mutation output is empty.");
  return JSON.parse(line) as unknown;
};

describeTurnSourceCandidateBuiltSession(
  "built bounded real Codex coding task",
  () => {
    it.runIf(realCodexConfigured && CODING_EVIDENCE_ENABLED)(
      "completes one workspace-write task with response-loss and restart recovery",
      async () => {
        assertReferenceRuntime();
        const codex = await requireOfficialCodex();
        const root = await createOwnedBuiltSessionRoot();
        const { authorizationRevision, codexDisabledMcpServers } =
          await prepareAuthorizedCodex({
            codex,
            commandId: "command_real_codex_coding_authorize",
            root,
            turnSourceCandidateTestEntries: true,
          });
        const sentinel = spawn("/bin/sleep", ["180"], { stdio: "ignore" });
        sentinels.add(sentinel);
        const sentinelProcessId = requireChildProcessId(sentinel.pid);
        const startedAt = new Date().toISOString();

        const codingNodeInput = { codex, codexDisabledMcpServers, root };
        const setupNode = await startCodingNode(codingNodeInput, {
          activationBarrier: true,
        });
        await assertCodexAuthorization(setupNode, authorizationRevision);
        const { repositoryPath, sessionId } = await createBuiltIdleSession(
          setupNode,
          "command_real_codex_coding",
          "repository-real-codex-coding",
        );
        const started = await runBuiltSessionCli(setupNode, [
          "session",
          "start",
          sessionId,
          "--expected-revision",
          "1",
          "--command-id",
          "command_real_codex_coding_start",
          "--json",
        ]);
        expect(started.code, started.stderr).toBe(0);
        await waitForActivationOrThrow(setupNode, sessionId);
        await removeSessionActivationBarrier(setupNode, sessionId);
        await requireRunningActivation(setupNode, sessionId);
        const initialBinding = runtimeBinding(
          setupNode.runtimeDirectory,
          sessionId,
        );
        const setupProcessIds = descendantSamples(
          requireChildProcessId(setupNode.child.pid),
        ).map(({ processId }) => processId);
        expect(await shutdownBuiltSessionNode(setupNode)).toBe(0);
        await waitForProcessesAbsent(setupProcessIds);

        const nodeStartup = await elapsed(() =>
          startCodingNode(codingNodeInput, {
            activationBarrier: true,
            dropMutationResponse: true,
            turnBarrier: true,
          }),
        );
        const node = nodeStartup.value;
        await assertCodexAuthorization(node, authorizationRevision);
        await waitForActivationOrThrow(node, sessionId);
        await removeSessionActivationBarrier(node, sessionId);
        await requireRunningActivation(node, sessionId);
        expect(runtimeBinding(node.runtimeDirectory, sessionId)).toEqual(
          initialBinding,
        );
        const runningSamples = descendantSamples(
          requireChildProcessId(node.child.pid),
        );
        expect(
          runningSamples.some(({ executable }) => executable === "codex"),
        ).toBe(true);
        const currentSession = await runBuiltSessionCli(node, [
          "session",
          "show",
          sessionId,
          "--json",
        ]);
        expect(currentSession.code, currentSession.stderr).toBe(0);
        const currentSessionRevision = sessionShowResultSchema.parse(
          parseBuiltSessionResult(currentSession.stdout),
        ).session.revision;

        const turnArguments = [
          "turn",
          "send",
          sessionId,
          "--prompt-stdin",
          "--expected-revision",
          currentSessionRevision,
          "--command-id",
          CODING_COMMAND_ID,
          "--json",
        ] as const;
        const turnStartedAt = process.hrtime.bigint();
        const lost = await runBuiltSessionCli(
          node,
          turnArguments,
          CODING_PROMPT,
        );
        expect(lost.code, lost.stderr).toBe(76);
        expect(lost.stdout).toBe("");
        expect(parseLostMutation(lost.stderr)).toMatchObject({
          error: { code: "outcome_unknown" },
          recovery: { commandId: CODING_COMMAND_ID },
        });
        const replay = await runBuiltSessionCli(
          node,
          turnArguments,
          CODING_PROMPT,
        );
        expect(replay.code, replay.stderr).toBe(0);
        expect(parseBuiltSessionResult(replay.stdout)).toMatchObject({
          delivery: "duplicate",
        });
        const turnId = requireTurnId(replay.stdout);
        await waitForSessionTurnBarrier(
          node,
          turnId,
          REAL_CODEX_TURN_DEADLINE_MS,
        );
        const turnMilliseconds =
          Number(process.hrtime.bigint() - turnStartedAt) / 1_000_000;

        const shown = await runBuiltSessionCli(node, [
          "turn",
          "show",
          turnId,
          "--include-content",
          "--json",
        ]);
        expect(shown.code, shown.stderr).toBe(0);
        const shownResult = parseBuiltSessionResult(shown.stdout);
        if (!Predicate.isObject(shownResult)) {
          throw new TypeError("The coding turn projection is invalid.");
        }
        const parsedTurn = parseTurnProjectionWithoutContentLeak(shownResult);
        expect(parsedTurn.turn.state).toBe("completed");
        if (parsedTurn.turn.state !== "completed") {
          throw new TypeError("The coding turn did not complete.");
        }
        const tokenUsage = parsedTurn.turn.tokenUsage;
        if (tokenUsage === undefined || tokenUsage.totalTokens <= 0) {
          throw new TypeError("The coding turn token usage is invalid.");
        }
        expect(parsedTurn.turn.responseText).toBe(CODING_RESPONSE);
        const responseBytes = Buffer.byteLength(CODING_RESPONSE, "utf8");
        const responseSha256 = createHash("sha256")
          .update(CODING_RESPONSE)
          .digest("hex");
        const codingTask = await captureCodingDiff(repositoryPath);

        const receipt = await runBuiltSessionCli(node, [
          "receipt",
          "show",
          CODING_COMMAND_ID,
          "--json",
        ]);
        expect(receipt.code, receipt.stderr).toBe(0);
        expect(
          receiptGetResultSchema.parse(parseBuiltSessionResult(receipt.stdout)),
        ).toMatchObject({ receipt: { state: "succeeded" } });
        const sdk = await connectLocalNode({
          profile: "default",
          runtimeRootOverride: root,
        });
        const status = await sdk.client.status({
          messageId: "real_codex_coding_resource_status",
        });
        expect(status.processResources).toMatchObject({
          activeTrees: 1,
          capability: {
            mode: "macos_cooperative",
            releaseQualified: false,
            sourceCandidate: true,
          },
          observations: {
            cpuTimeMilliseconds: {
              availableTrees: 1,
              maximumValue: expect.any(Number),
              state: "available",
              unavailableTrees: 0,
            },
            fileDescriptorCount: {
              availableTrees: 1,
              maximumValue: expect.any(Number),
              state: "available",
              unavailableTrees: 0,
            },
            ioReadBytes: {
              availableTrees: 1,
              maximumValue: expect.any(Number),
              state: "available",
              unavailableTrees: 0,
            },
            ioWriteBytes: {
              availableTrees: 1,
              maximumValue: expect.any(Number),
              state: "available",
              unavailableTrees: 0,
            },
            observedPeakRssBytes: {
              availableTrees: 1,
              maximumValue: expect.any(Number),
              state: "available",
              unavailableTrees: 0,
            },
            processCount: {
              availableTrees: 1,
              maximumValue: expect.any(Number),
              state: "available",
              unavailableTrees: 0,
            },
            rssBytes: {
              availableTrees: 1,
              maximumValue: expect.any(Number),
              state: "available",
              unavailableTrees: 0,
            },
            treeCount: 1,
          },
          supervision: { trackedTrees: 1, watcherFibers: 1 },
        });
        const observations = status.processResources.observations;
        expect(observations.cpuTimeMilliseconds.maximumValue).toBeGreaterThan(
          0,
        );
        expect(observations.fileDescriptorCount.maximumValue).toBeGreaterThan(
          0,
        );
        expect(observations.observedPeakRssBytes.maximumValue).toBeGreaterThan(
          0,
        );
        expect(observations.processCount.maximumValue).toBeGreaterThan(0);
        expect(observations.rssBytes.maximumValue).toBeGreaterThan(0);

        const firstKnownProcessIds = runningSamples.map(
          ({ processId }) => processId,
        );
        expect(await shutdownBuiltSessionNode(node)).toBe(0);
        await waitForProcessesAbsent(firstKnownProcessIds);
        expect(processExists(sentinelProcessId)).toBe(true);

        const restarted = await startCodingNode(codingNodeInput, {
          activationBarrier: true,
        });
        await assertCodexAuthorization(restarted, authorizationRevision);
        await waitForActivationOrThrow(restarted, sessionId);
        await removeSessionActivationBarrier(restarted, sessionId);
        await requireRunningActivation(restarted, sessionId);
        expect(runtimeBinding(restarted.runtimeDirectory, sessionId)).toEqual(
          initialBinding,
        );
        const replayAfterRestart = await runBuiltSessionCli(
          restarted,
          turnArguments,
          CODING_PROMPT,
        );
        expect(replayAfterRestart.code, replayAfterRestart.stderr).toBe(0);
        expect(
          parseBuiltSessionResult(replayAfterRestart.stdout),
        ).toMatchObject({
          delivery: "duplicate",
          turnId,
        });
        const receiptAfterRestart = await runBuiltSessionCli(restarted, [
          "receipt",
          "show",
          CODING_COMMAND_ID,
          "--json",
        ]);
        expect(receiptAfterRestart.code, receiptAfterRestart.stderr).toBe(0);
        expect(
          receiptGetResultSchema.parse(
            parseBuiltSessionResult(receiptAfterRestart.stdout),
          ),
        ).toMatchObject({ receipt: { state: "succeeded" } });
        const events = await runBuiltSessionCli(restarted, [
          "session",
          "events",
          sessionId,
          "--limit",
          "16",
          "--json",
        ]);
        expect(events.code, events.stderr).toBe(0);
        const eventTypes = sessionEventsListResultSchema
          .parse(parseBuiltSessionResult(events.stdout))
          .items.map(({ eventType }) => eventType);
        expect(eventTypes).toEqual([
          "session.created",
          "session.start.requested",
          "session.runtime.started",
          "session.runtime.recovery.requested",
          "session.runtime.resumed",
          "turn.queued",
          "turn.dispatching",
          "turn.started",
          "turn.completed",
          "session.runtime.recovery.requested",
          "session.runtime.resumed",
        ]);
        const resumedSamples = descendantSamples(
          requireChildProcessId(restarted.child.pid),
        );
        const secondKnownProcessIds = resumedSamples.map(
          ({ processId }) => processId,
        );
        expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
        await waitForProcessesAbsent(secondKnownProcessIds);
        expect(processExists(sentinelProcessId)).toBe(true);

        const releaseManifest = JSON.parse(
          await readFile(BUILT_SESSION_NODE_RELEASE_MANIFEST_PATH, "utf8"),
        ) as unknown;
        expect(releaseManifest).toMatchObject({
          release: {
            missingEvidence: F1_MISSING_RELEASE_EVIDENCE,
            qualified: false,
          },
        });
        await writeEvidence({
          ...(await evidenceIdentity(codex, node)),
          authorizationRestartVerified: true,
          authorizationRevision,
          codingTask,
          completedAt: new Date().toISOString(),
          modelTurnCount: 1,
          processEvidence: {
            firstKnownProcessIds,
            firstSurvivors: firstKnownProcessIds.filter(processExists),
            resumedSamples,
            runningSamples,
            secondKnownProcessIds,
            secondSurvivors: secondKnownProcessIds.filter(processExists),
            sentinelPreserved: processExists(sentinelProcessId),
            sentinelProcessId,
          },
          release: {
            missingEvidence: F1_MISSING_RELEASE_EVIDENCE,
            qualified: false,
          },
          resourceAccounting: status.processResources,
          responseLossRecovered: true,
          runtimeBindingSha256: bindingDigest(initialBinding),
          sandboxMode: "workspace-write",
          startedAt,
          timingsMilliseconds: {
            nodeStartup: nodeStartup.milliseconds,
            turn: turnMilliseconds,
          },
          turn: {
            eventTypes,
            redactedFailureReason: "not_applicable",
            responseBytes,
            responseSha256,
            state: parsedTurn.turn.state,
            tokenUsage,
          },
        });
        await stopSentinel(sentinel);
        sentinels.delete(sentinel);
      },
      240_000,
    );
  },
);
