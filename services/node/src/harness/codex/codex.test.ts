import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it as effectIt } from "@effect/vitest";
import type { Connection, Turn } from "@maiaos/protocol";
import {
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type CodexLaunchAuthorization,
  type ManagedProcessExit,
  type ProcessCleanupOutcome,
  type ProcessResourceLaunchRequest,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerService,
} from "../../runtime/process/resource/contract/index.js";
import {
  makeNativeProcessResourceManager,
  makeTestProcessResourceManager,
  processHostCapabilityBit,
  withCodexIntegrationAuthorization,
} from "../../runtime/process/resource/index.js";
import {
  applyCodexIntegrationAuthorization,
  createCodexIntegrationPlan,
} from "../../runtime/process/resource/integration-authorization/index.js";
import {
  CgroupDelegation,
  helperEnvironment,
  LandlockAbi,
  type NativeProcessHostAdapterService,
  type NativeProcessHostProcess,
  PROCESS_HOST_FILESYSTEM_VARIABLE,
} from "../../runtime/process/resource/native-host/index.js";
import type { SessionSkill } from "../../skills-sync/index.js";
import { makeMigratedTestDatabaseFile } from "../../testing/database/index.js";
import { workspaceWorkerCli } from "../../testing/executor-node/index.js";
import {
  FAKE_CODEX_APP_SERVER_SOURCE,
  FAKE_CODEX_HANG_MARKER,
} from "../../testing/fake-runtimes/index.js";
import { MAIA_WORKER_SKILL } from "../../worker-skill/index.js";
import type { ExecutorSessionActivationInput } from "../conversation/index.js";
import { forbiddenGatewayProxy } from "../testing/gateway-proxy.js";
import { WORKER_MCP_SERVER } from "../worker-mcp/index.js";

import {
  type CodexExecutorDependencies,
  openCodexConversation,
  STOP_TEARDOWN_MS,
  STOP_WINDOW_MS,
} from "./session/index.js";
import { codexHostLaunch } from "./session-launch/index.js";
import {
  activation,
  failureOf,
  setup,
  untilReceived,
  useSessionFixture,
} from "./testing/session-fixture.js";
import { acquireCodexSessionProcess } from "./transport/index.js";

const fileSystem = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);
const noQueuedTurns: Turn[] = [];
let directory = "";

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-codex-orchestrator-")),
  );
  await writeFile(join(directory, "driver.mjs"), FAKE_CODEX_APP_SERVER_SOURCE, {
    encoding: "utf8",
    mode: 0o600,
  });
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
});

const connection = (): Connection => ({
  configRoot: { kind: "maia-managed", path: join(directory, "account") },
  connectionId: "connection_01",
  createdAt: "2026-09-29T20:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "codex-work",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-09-29T20:00:00.000Z",
});

/** A launch's credential file and the Node origin, as the Node's credential service names them (G1). */
const launchCredential = (sessionId: string) =>
  Effect.succeed({
    credentialFile: `/state/session-credentials/${sessionId}/credential`,
    origin: "http://127.0.0.1:41999",
  });

type Launch = {
  readonly role?: ExecutorSessionActivationInput["role"];
  readonly syncedSkills?: readonly SessionSkill[];
};

/** Opens a read-access Session on the fake app-server in `mode`, with the worker Skill. */
const open = (
  name: string,
  mode: string,
  { role, syncedSkills }: Launch = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      openCodexConversation({
        activation: {
          access: "read",
          activationAttemptId: "launching:attempt",
          commandId: "command_codex_session",
          executor: { connectionId: "connection_01", kind: "codex-cli" },
          nodePrivateRoot: join(directory, name),
          onFailed: () => Effect.void,
          onStarted: () => Effect.void,
          request: { kind: "start" },
          runtimeDirectory: join(directory, name, "run"),
          ...(role === undefined ? {} : { role }),
          sessionId: "session_codex",
          turns: {
            beforeDispatch: () => Effect.void,
            claimNext: () => Effect.sync(() => noQueuedTurns.shift()),
            onCompleted: () => Effect.void,
            onFailed: () => Effect.void,
            onInterrupted: () => Effect.void,
            onStarted: () => Effect.void,
          },
          workingDirectory: directory,
          workspaceId: "workspace_codex",
        },
        dependencies: {
          environment: {
            ["PATH"]: "/usr/bin:/bin",
          },
          fileSystem,
          maiaVersion: "0.0.0",
          manager: makeTestProcessResourceManager().manager,
          readConnection: () => Effect.succeed(connection()),
          recordLimit: () => Effect.void,
          resolveExecutable: () =>
            Effect.succeed({
              executable: process.execPath,
              prefixArguments: [
                join(directory, "driver.mjs"),
                join(directory, `${name}.log`),
                mode,
              ],
            }),
          sessionCredential: (sessionId) => launchCredential(sessionId),
          workerCli: workspaceWorkerCli(),
        },
        preparation: {
          skills: [{ digest: MAIA_WORKER_SKILL.digest, name: "maia-worker" }],
          ...(syncedSkills === undefined ? {} : { syncedSkills }),
        },
      }),
    ),
  );

/** The app-server arguments of a read-access launch that got the worker Skill. */
const launchArguments = async (
  name: string,
  launch: Launch = {},
): Promise<string[]> => {
  await open(name, "mcp-worker", launch);
  const log = join(directory, `${name}.log.launch`);
  return (JSON.parse(await readFile(log, "utf8")) as { argv: string[] }).argv;
};

it("gives every read-only Session the worker MCP and Skill, whatever its role (D-480)", async () => {
  const [orchestrator, worker] = await Promise.all([
    launchArguments("orchestrator", { role: "orchestrator" }),
    launchArguments("worker"),
  ]);
  const server = `mcp_servers.${WORKER_MCP_SERVER}=`;
  expect(orchestrator.find((value) => value.startsWith(server))).toContain(
    ',"mcp","--worker","--credential-file",',
  );
  expect(orchestrator).toContain('default_permissions="maia-read"');
  expect(orchestrator).toContain(
    `developer_instructions=${JSON.stringify(`# Skill: maia-worker\n\n${MAIA_WORKER_SKILL.instructions}`)}`,
  );
  // The preparation names the reviewed copy's digest; Codex gets that copy's body.
  const reviewed = await readFile(
    fileURLToPath(
      new URL(
        "../../../../../plugins/maia/worker-skills/maia-worker/SKILL.md",
        import.meta.url,
      ),
    ),
  );
  expect(createHash("sha256").update(reviewed).digest("hex")).toBe(
    MAIA_WORKER_SKILL.digest,
  );
  const launched = orchestrator.find((value) =>
    value.startsWith("developer_instructions="),
  );
  expect(
    JSON.parse(launched?.slice("developer_instructions=".length) ?? "null"),
  ).toBe(
    `# Skill: maia-worker\n\n${reviewed.toString("utf8").split("\n---\n")[1]?.trim() ?? ""}`,
  );
  expect(launched).toContain("Git directory is read-only");
  expect(worker.find((value) => value.startsWith(server))).toContain(
    ',"mcp","--worker","--credential-file",',
  );
  expect(worker).toContain('default_permissions="maia-read"');
  expect(worker).toContain(launched);
});

it("names the synced Skills in the instructions and keeps Codex's Skills list off (D-234)", async () => {
  const skill = {
    digest: `sha256:${"a".repeat(64)}`,
    directory: join(directory, "synced"),
    files: [],
    key: "team",
  };
  const argv = await launchArguments("synced", {
    syncedSkills: [
      { ...skill, description: "Writes team notes.", name: "team-notes" },
      { ...skill, name: "review" },
    ],
  });
  const launched = argv.find((value) =>
    value.startsWith("developer_instructions="),
  );
  const instructions = JSON.parse(
    launched?.slice("developer_instructions=".length) ?? "null",
  ) as string;
  expect(instructions).toContain(
    `# Skill: maia-worker\n\n${MAIA_WORKER_SKILL.instructions}\n\n# Synced Skills\n`,
  );
  expect(instructions).toContain(
    "read its `.agents/skills/<name>/SKILL.md` and follow it.\n\n- team-notes: Writes team notes.\n- review",
  );
  expect(argv).toContain("skills.include_instructions=false");
});

it("says how the app-server ended when it exits before it answers", async () => {
  await expect(open("exit", "exit-at-start")).rejects.toMatchObject({
    code: "transport_failed",
    message: "The Codex app-server process is unavailable (exit code 3).",
  });
});

const HOST_DRIVER_SOURCE = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [log, mode] = process.argv.slice(2);
let config;
try { config = readFileSync(join(process.env.CODEX_HOME ?? join(process.env.HOME ?? "", ".codex"), "config.toml"), "utf8"); } catch {}
writeFileSync(log + ".launch", JSON.stringify({ argv: process.argv.slice(4), config, env: process.env }));
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const posture = (params) => mode === "ignore-posture"
  ? { approvalPolicy: "never", sandbox: { type: "readOnly" } }
  : { approvalPolicy: params.approvalPolicy, sandbox: { type: params.sandbox === "danger-full-access" ? "dangerFullAccess" : "readOnly" } };
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const message = JSON.parse(line);
    appendFileSync(log, line + "\\n");
    if (message.method === "initialize") send({ id: message.id, result: { userAgent: "maia_node/0.163.0 (test)" } });
    else if (message.method === "account/read") send({ id: message.id, result: { account: null, requiresOpenaiAuth: false } });
    else if (message.method === "thread/start" || message.method === "thread/resume") {
      send({ id: message.id, result: { thread: { id: "thread_host" }, ...posture(message.params) } });
      if (mode === "user-mcp") send({ method: "mcpServer/startupStatus/updated", params: { name: "user-server", status: "starting" } });
    }
  }
});
`;

/** The Node's environment; its PATH leads to the stand-in `maia`, as an installed Node's does. */
const hostNodeEnvironment = (): Record<string, string> =>
  Object.fromEntries([
    ["CODEX_HOME", "/home/user/other-codex"],
    ["GH_TOKEN", "gh-token"],
    ["HOME", "/home/user"],
    ["MAIA_NODE_TOKEN", "operator-bearer"],
    ["MAIA_PORTS", "41003"],
    ["OPENAI_API_KEY", "openai-key"],
    ["PATH", "/usr/bin:/bin"],
    ["TMPDIR", "/tmp/user"],
    ["USER", "user"],
  ]);

type HostRun = {
  readonly activation?: Partial<ExecutorSessionActivationInput>;
  readonly configRoot?: Connection["configRoot"];
  readonly dependencies?: Partial<CodexExecutorDependencies>;
  /** The custom endpoint `maia setup` recorded from the CLI's own config. */
  readonly endpoint?: NonNullable<Connection["endpoint"]>;
  readonly executor?: Connection["executor"];
  readonly mode?: string;
};

type HostLaunch = {
  readonly argv: string[];
  /** The `config.toml` the child found where Codex resolves it. */
  readonly config?: string;
  readonly env: Record<string, string>;
  readonly requests: { method: string; params: Record<string, unknown> }[];
};

const hostCredentialCalls: string[] = [];

/** Opens a host-authority Session against a driver, then reads what it recorded. */
const launchHost = async (input: HostRun = {}): Promise<HostLaunch> => {
  const root = await mkdtemp(join(directory, "host-"));
  await writeFile(join(root, "driver.mjs"), HOST_DRIVER_SOURCE, "utf8");
  const log = join(root, "driver.log");
  await Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(
        openCodexConversation({
          activation: {
            access: "write",
            activationAttemptId: "launching:attempt",
            commandId: "command_codex_host",
            executor: { connectionId: "connection_01", kind: "codex-cli" },
            hostAuthority: { permission: "never" },
            nodePrivateRoot: join(root, "state"),
            onFailed: () => Effect.void,
            onStarted: () => Effect.void,
            request: { kind: "start" },
            runtimeDirectory: join(root, "run"),
            sessionId: "session_codex_host",
            turns: {
              beforeDispatch: () => Effect.void,
              claimNext: () => Effect.sync(() => noQueuedTurns.shift()),
              onCompleted: () => Effect.void,
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workingDirectory: directory,
            workspaceId: "workspace_codex",
            ...input.activation,
          },
          dependencies: {
            environment: hostNodeEnvironment(),
            fileSystem,
            gatewayProxy: forbiddenGatewayProxy,
            maiaVersion: "0.0.0",
            manager: makeTestProcessResourceManager().manager,
            readConnection: () =>
              Effect.succeed({
                ...connection(),
                configRoot: input.configRoot ?? { kind: "system-default" },
                ...(input.endpoint === undefined
                  ? {}
                  : { endpoint: input.endpoint }),
                executor: input.executor ?? "codex-cli",
              }),
            recordLimit: () => Effect.void,
            resolveExecutable: () =>
              Effect.succeed({
                executable: process.execPath,
                prefixArguments: [
                  join(root, "driver.mjs"),
                  log,
                  input.mode ?? "echo",
                ],
              }),
            sessionCredential: (sessionId) =>
              Effect.andThen(
                Effect.sync(() => hostCredentialCalls.push(sessionId)),
                launchCredential(sessionId),
              ),
            workerCli: workspaceWorkerCli(),
            ...input.dependencies,
          },
        }),
        // A breach arrives as a notification after the thread opens; a quiet
        // window shows the Session survives the user's own MCP servers.
        (conversation) =>
          Effect.raceFirst(conversation.failure, Effect.sleep("200 millis")),
      ),
    ),
  );
  const launch = JSON.parse(await readFile(`${log}.launch`, "utf8")) as Pick<
    HostLaunch,
    "argv" | "config" | "env"
  >;
  const requestLog = await readFile(log, "utf8");
  const requests = requestLog
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as HostLaunch["requests"][number]);
  return { ...launch, requests };
};

type OwnerKind = "codex-probe" | "codex-session";

/** Approves the stand-in binary for the given owners, as `integration apply` would for Codex. */
const seedCodexAuthorization = (
  databasePath: string,
  ownerKinds: readonly OwnerKind[],
): void => {
  const policy = {
    adapterVersion: "codex-0.163.0",
    sandboxPolicyRevision: "sandbox-v1",
    vouchPolicyRevision: "vouch-v1",
  };
  const database = makeMigratedTestDatabaseFile(
    databasePath,
    "2024-08-16T10:00:00.000Z",
  );
  createCodexIntegrationPlan(database, {
    commandId: "command_plan_host",
    planId: "plan_host",
    recordedAt: "2024-08-16T10:00:01.000Z",
    requestDigest: "digest_plan_host",
    target: {
      ...policy,
      executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
      executablePath: process.execPath,
      executableSha256: "0".repeat(64),
      ownerKinds,
    },
  });
  applyCodexIntegrationAuthorization(database, {
    commandId: "command_apply_host",
    planId: "plan_host",
    policy,
    recordedAt: "2024-08-16T10:00:02.000Z",
    requestDigest: "digest_apply_host",
  });
  database.close();
};

const hostRefusal = (input: HostRun) =>
  launchHost(input).then(
    () => "launched",
    (error: unknown) =>
      typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : "unknown",
  );

const standInStop = () =>
  makeNodeRuntimeError("transport_failed", "Stand-in stop.");

const helperExecutable = "/opt/codex/bin/codex";

const hostActivation = {
  commandId: "command_codex_host",
  executor: { connectionId: "connection_codex", kind: "codex-cli" },
  hostAuthority: {},
  sessionId: "session_codex_host",
  workingDirectory: "/home/user/checkout",
  workspaceId: "workspace_codex",
} as ExecutorSessionActivationInput;

const authorization = (): CodexLaunchAuthorization => ({
  authorizationRevision: "authorization_revision_v1",
  fenceId: "fence_01",
  onLaunchFailed: () => Effect.void,
  onPreparedToStart: () => Effect.void,
  onTreeSettled: () => Effect.void,
  permitId: "permit_01",
  policy: {
    adapterVersion: "codex-0.1.0",
    sandboxPolicyRevision: "sandbox-v1",
    vouchPolicyRevision: "vouch-v1",
  },
  vouchTarget: {
    adapter: "codex",
    adapterVersion: "codex-0.1.0",
    executablePath: helperExecutable,
    ownerKinds: ["codex-probe", "codex-session"],
    sandboxPolicyRevision: "sandbox-v1",
    sha256: "0".repeat(64),
    vouchPolicyRevision: "vouch-v1",
  },
});

/** The request the planned host Session hands the manager, read at its admission step. */
const plannedRequest = async (): Promise<ProcessResourceLaunchRequest> => {
  const seen: ProcessResourceLaunchRequest[] = [];
  const { manager } = makeTestProcessResourceManager({
    admitRequest: (request) =>
      Effect.sync(() => {
        seen.push(request);
      }).pipe(Effect.andThen(Effect.fail(standInStop()))),
  });
  await Effect.runPromise(
    Effect.scoped(
      Effect.result(
        acquireCodexSessionProcess(
          manager,
          codexHostLaunch({
            activation: hostActivation,
            base: Object.fromEntries([
              ["HOME", "/home/user"],
              ["PATH", "/usr/bin"],
            ]),
            executable: helperExecutable,
            prefixArguments: [],
          }),
        ),
      ),
    ),
  );
  const [request] = seen;
  if (request === undefined) throw new Error("No launch was planned.");
  return request;
};

/** Every capability a Linux host reports, so the stand-in passes the hard-containment tier check. */
const everyCapability = Object.values(processHostCapabilityBit).reduce(
  (bitmap, bit) => bitmap | bit,
  0n,
);

const standInCleanOutcome: ProcessCleanupOutcome = {
  proof: "cooperative_group_complete",
  state: "clean",
};

const standInCleanExit: ManagedProcessExit = {
  code: 0,
  signal: JSON.parse("null") as null,
  state: "exited",
};

/** A live stand-in tree that the adapter hands back once the manager registered it. */
const standInProcess = (
  treeId: string,
  exit: Deferred.Deferred<ManagedProcessExit, NodeRuntimeError>,
  cleanup: Deferred.Deferred<ProcessCleanupOutcome, NodeRuntimeError>,
): NativeProcessHostProcess => ({
  capabilityBitmap: everyCapability,
  cleanup: Deferred.await(cleanup),
  exit: Deferred.await(exit),
  latestSnapshot: Effect.undefined,
  recentSnapshots: Effect.succeed([]),
  samplingDiagnostics: Effect.succeed({
    observedAtMilliseconds: [],
    retainedSampleCount: 0,
    sampleCount: 0,
  }),
  standardError: Stream.empty,
  standardOutput: Stream.empty,
  terminate: Effect.all(
    [
      Deferred.succeed(cleanup, standInCleanOutcome),
      Deferred.succeed(exit, standInCleanExit),
    ],
    { discard: true },
  ).pipe(Effect.as(standInCleanOutcome)),
  treeId,
});

/**
 * Passes the request to the real Linux native manager, which hands the launch
 * to a stand-in helper, and returns the launch request that helper received.
 * It shows the request reaching the manager; no real helper runs the process.
 */
const launchedOnLinux = async (request: ProcessResourceLaunchRequest) => {
  const launches: Parameters<NativeProcessHostAdapterService["launch"]>[0][] =
    [];
  const logged: unknown[] = [];
  const logger = Logger.make(({ message }) => {
    logged.push(message);
  });
  const adapter: NativeProcessHostAdapterService = {
    admissionAuthority: "process_resource_manager",
    adopt: () => Effect.die("This stand-in helper never adopts."),
    launch: (launch) =>
      Effect.gen(function* () {
        launches.push(launch);
        const registration = yield* launch.registerPrepared({
          capabilityBitmap: everyCapability,
          selectedTier: launch.request.selectedTier,
          targetTriple: launch.targetTriple,
        });
        return standInProcess(
          registration.treeId,
          yield* Deferred.make<ManagedProcessExit, NodeRuntimeError>(),
          yield* Deferred.make<ProcessCleanupOutcome, NodeRuntimeError>(),
        );
      }),
  };
  const facts = Layer.mergeAll(
    Layer.succeed(
      CgroupDelegation,
      CgroupDelegation.of({ state: Effect.succeed("delegated") }),
    ),
    Layer.succeed(
      LandlockAbi,
      LandlockAbi.of({ state: Effect.succeed("scoped") }),
    ),
  );
  const spawned = await Effect.runPromise(
    Effect.scoped(
      makeNativeProcessResourceManager(adapter, "linux-x64", {
        architecture: "x64",
        platform: "linux",
      }).pipe(
        Effect.flatMap((manager) =>
          (
            manager as ProcessResourceManagerService & {
              readonly [processResourceManagerAuthorizedSpawn]: (
                request: ProcessResourceLaunchRequest,
                authorization: { readonly codex: CodexLaunchAuthorization },
              ) => ReturnType<ProcessResourceManagerService["spawn"]>;
            }
          )[processResourceManagerAuthorizedSpawn](request, {
            codex: authorization(),
          }),
        ),
        Effect.map((process) => process.treeId),
      ),
    ).pipe(Effect.provide(Layer.mergeAll(facts, Logger.layer([logger])))),
  );
  return { launches, logged, spawned };
};

const WORKER_SKILL_TEXT = `# Skill: maia-worker\n\n${MAIA_WORKER_SKILL.instructions}`;

describe("host-authority Codex launch", () => {
  it("starts the app-server with the user's configuration plus Maia's worker Skill and MCP server, and a thread at full access", async () => {
    const { argv, requests } = await launchHost();
    expect(argv).toEqual([
      "app-server",
      "--stdio",
      "-c",
      `projects={${JSON.stringify(directory)}={trust_level="trusted"}}`,
      "--enable",
      "default_mode_request_user_input",
      "-c",
      `developer_instructions=${JSON.stringify(WORKER_SKILL_TEXT)}`,
      "-c",
      expect.stringMatching(/^mcp_servers\.maia_worker=\{command="\/bin\/sh"/u),
    ]);
    const server = argv.at(-1) ?? "";
    expect(server).toContain(
      '"mcp","--worker","--credential-file","/state/session-credentials/session_codex_host/credential","--origin","http://127.0.0.1:41999"]',
    );
    expect(server).not.toContain("env_vars");
    expect(requests.map((request) => request.method)).not.toContain(
      "config/read",
    );
    const thread = requests.find(
      (request) => request.method === "thread/start",
    );
    expect(thread?.params).toEqual({
      approvalPolicy: "never",
      cwd: directory,
      sandbox: "danger-full-access",
    });
    expect(hostCredentialCalls).toContain("session_codex_host");
  });

  it("gives the child the allow-list and no Maia variable, never a Session credential, the operator's bearer or an ambient account folder (G1)", async () => {
    const { env } = await launchHost();
    expect(Object.keys(env).filter((key) => key.startsWith("MAIA_"))).toEqual(
      [],
    );
    expect(env).toMatchObject(
      Object.fromEntries([
        ["GH_TOKEN", "gh-token"],
        ["HOME", "/home/user"],
        ["PATH", "/usr/bin:/bin"],
        ["TMPDIR", "/tmp/user"],
        ["USER", "user"],
      ]),
    );
    expect(env).not.toHaveProperty("OPENAI_API_KEY");
    expect(env).not.toHaveProperty("CODEX_HOME");
  });

  it("runs an account adopted from the CLI's config with its provider and helper in effect, never running the helper or setting a key", async () => {
    const home = await mkdtemp(join(directory, "codex-home-"));
    await mkdir(join(home, ".codex"), { recursive: true });
    const ran = join(home, "helper-ran");
    const helper = join(home, "print-key");
    await writeFile(helper, `#!/bin/sh\ntouch '${ran}'\necho key\n`, {
      mode: 0o700,
    });
    const config = `model_provider = "proxy"\n[model_providers.proxy]\nbase_url = "https://proxy.example.test/v1"\n[model_providers.proxy.auth]\ncommand = "${helper}"\n`;
    await writeFile(join(home, ".codex", "config.toml"), config);
    const launch = await launchHost({
      dependencies: {
        environment: Object.fromEntries([
          ...Object.entries(hostNodeEnvironment()),
          ["HOME", home],
        ]),
      },
      endpoint: { credential: "cli-config", host: "proxy.example.test" },
    });
    expect(launch.config).toBe(config);
    expect(launch.argv.slice(0, 2)).toEqual(["app-server", "--stdio"]);
    expect(launch.env.HOME).toBe(home);
    expect(
      Object.keys(launch.env).filter((key) =>
        /^(CODEX_HOME|OPENAI|MAIA_GATEWAY)/u.test(key),
      ),
    ).toEqual([]);
    expect(
      await readFile(ran, "utf8").then(
        () => "ran",
        () => "never ran",
      ),
    ).toBe("never ran");
  });

  it("starts and resumes with the Session's persisted approval policy, and defaults to on-request", async () => {
    const policies = ["untrusted", "on-request", "never"];
    const started = await Promise.all(
      policies.map((permission) =>
        launchHost({ activation: { hostAuthority: { permission } } }),
      ),
    );
    expect(
      started.map((launch) => launch.requests.at(-1)?.params.approvalPolicy),
    ).toEqual(policies);
    const unspecified = await launchHost({
      activation: { hostAuthority: {} },
    });
    expect(unspecified.requests.at(-1)?.params.approvalPolicy).toBe(
      "on-request",
    );
    const resumed = await launchHost({
      activation: {
        hostAuthority: { permission: "untrusted" },
        request: {
          kind: "resume",
          runtimeSessionId: "thread_old",
          runtimeThreadId: "thread_old",
        },
      },
    });
    expect(resumed.requests.at(-1)).toMatchObject({
      method: "thread/resume",
      params: {
        approvalPolicy: "untrusted",
        sandbox: "danger-full-access",
        threadId: "thread_old",
      },
    });
  });

  it("fails the launch when Codex reports a different posture than the one asked", async () => {
    expect(await hostRefusal({ mode: "ignore-posture" })).toBe("frame_invalid");
    expect(
      await hostRefusal({
        activation: { hostAuthority: { permission: "untrusted" } },
        mode: "ignore-posture",
      }),
    ).toBe("frame_invalid");
  });

  it("refuses a policy the app-server lacks (on-failure), a Claude mode, a gateway and a Maia-managed Connection, before any process starts", async () => {
    const outcomes = await Promise.all([
      hostRefusal({
        activation: { hostAuthority: { permission: "on-failure" } },
      }),
      hostRefusal({
        activation: { hostAuthority: { permission: "acceptEdits" } },
      }),
      hostRefusal({ executor: "gateway" }),
      hostRefusal({
        configRoot: { kind: "maia-managed", path: join(directory, "account") },
      }),
    ]);
    expect(outcomes).toEqual([
      "configuration_invalid",
      "configuration_invalid",
      "configuration_invalid",
      "configuration_invalid",
    ]);
  });

  it("keeps a host Session alive when the user's own MCP servers start", async () => {
    expect(await hostRefusal({ mode: "user-mcp" })).toBe("launched");
  });

  it("is admitted by the Codex integration authorization like any Codex Session, and by nothing else", async () => {
    const admitted: ProcessResourceLaunchRequest[] = [];
    const stop = makeNodeRuntimeError("transport_failed", "Stand-in stop.");
    const { manager: stub } = makeTestProcessResourceManager({
      authorizeRequest: (request) =>
        Effect.sync(() => {
          admitted.push(request);
        }).pipe(Effect.andThen(Effect.fail(stop))),
    });
    const launchThrough = async (ownerKinds: readonly OwnerKind[]) => {
      const databasePath = join(
        directory,
        `authorization-${String(ownerKinds.length)}.sqlite`,
      );
      seedCodexAuthorization(databasePath, ownerKinds);
      const manager = await Effect.runPromise(
        Effect.scoped(
          withCodexIntegrationAuthorization({
            databasePath,
            enabled: true,
            manager: stub,
          }),
        ),
      );
      return hostRefusal({ dependencies: { manager } });
    };
    expect(await launchThrough(["codex-probe"])).toBe("transport_failed");
    expect(admitted).toEqual([]);
    expect(await launchThrough(["codex-probe", "codex-session"])).toBe(
      "transport_failed",
    );
    expect(admitted[0]).toMatchObject({
      arguments_: expect.arrayContaining(["app-server", "--stdio"]),
      executable: process.execPath,
      owner: { kind: "codex-session", sessionId: "session_codex_host" },
    });
  });

  it("caps the host tree's memory at the host policy and names that cap when the tree starts (SELF-FU12)", async () => {
    const request = await plannedRequest();
    expect(request.limits.maximumMemoryBytes).toBe(64 * 1024 * 1024 * 1024);
    const { logged, spawned } = await launchedOnLinux(request);
    expect(logged).toContainEqual([
      "maia.node.process_resource_session_tree_registered",
      new Map<string, unknown>([
        ["maximumMemoryBytes", 64 * 1024 * 1024 * 1024],
        ["ownerKind", "codex-session"],
        ["sessionId", "session_codex_host"],
        ["treeId", spawned],
      ]),
    ]);
  });

  it("asks the Linux helper for no filesystem rules and no read denials", async () => {
    const request = await plannedRequest();
    expect(request).not.toHaveProperty("filesystem");
    expect(request).not.toHaveProperty("readDenials");
    const { launches, spawned } = await launchedOnLinux(request);
    const [launch] = launches;
    expect(spawned).toEqual(expect.any(String));
    expect(launches).toHaveLength(1);
    expect(launch?.request).not.toHaveProperty("readDenials");
    expect(launch?.request).not.toHaveProperty("filesystem");
    expect(launch?.request.arguments_.slice(-8)).toEqual([
      "app-server",
      "--stdio",
      "-c",
      'projects={"/home/user/checkout"={trust_level="trusted"}}',
      "--enable",
      "default_mode_request_user_input",
      "-c",
      `developer_instructions=${JSON.stringify(WORKER_SKILL_TEXT)}`,
    ]);
    expect(launch?.request.owner).toMatchObject({ kind: "codex-session" });
    expect(
      helperEnvironment(
        { targetTriple: "linux-x64" },
        {
          authorization: { codex: authorization() },
          owner: request.owner,
        },
      ),
    ).toEqual(
      Object.fromEntries([
        [PROCESS_HOST_FILESYSTEM_VARIABLE, "vendor-sandbox"],
      ]),
    );
  });
});

useSessionFixture();

/** Whether a process with `pid` still exists. */
const running = (pid: number) =>
  Effect.exit(
    Effect.try(() => {
      process.kill(pid, 0);
    }),
  ).pipe(Effect.map(Exit.isSuccess));

/** The process id of the newest stand-in Codex the log records. */
const newestWorker = (log: string) =>
  Effect.promise(() => readFile(`${log}.launches`, "utf8")).pipe(
    Effect.map((text) =>
      Number(/"pid":(\d+)\}\s*$/u.exec(text)?.[1] ?? Number.NaN),
    ),
  );

describe("a person's interrupt Codex ignores", () => {
  effectIt.effect(
    "stops the worker by force when Codex ignores a person's interrupt for the stop window, and settles the turn only once the worker is gone",
    () =>
      Effect.gen(function* () {
        const { dependencies, harness } = yield* Effect.promise(() =>
          setup("deaf-interrupt"),
        );
        const conversation = yield* openCodexConversation({
          activation: activation(harness.root),
          dependencies,
        });
        const run = yield* conversation.prompt({
          message: FAKE_CODEX_HANG_MARKER,
          requestId: "codex.turn.deaf-interrupt",
          turnId: "turn_01",
        });
        const worker = yield* newestWorker(harness.log);
        expect(yield* running(worker)).toBe(true);
        const settled = yield* Effect.forkChild(failureOf(run));
        const runtime = yield* Effect.forkChild(
          Effect.flip(conversation.failure),
        );
        yield* run.interrupt ?? Effect.void;
        yield* untilReceived(harness.log, "turn/interrupt");
        yield* TestClock.adjust(Duration.millis(STOP_WINDOW_MS));

        const forced = yield* Fiber.join(settled);
        expect(yield* running(worker)).toBe(false);
        expect(forced.code).toBe("deadline_exceeded");
        expect((yield* Fiber.join(runtime)).code).toBe("deadline_exceeded");
      }).pipe(Effect.scoped),
    30_000,
  );
});

/** The SDK's client deadline for `turn.interrupt`, as its source states it. */
const sdkInterruptDeadline = async () => {
  const source = await readFile(
    fileURLToPath(
      new URL(
        "../../../../../packages/sdk/src/node/deadlines/deadlines.ts",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  return Number(
    /TURN_INTERRUPT_DEADLINE_MS = ([\d_]+);/u
      .exec(source)?.[1]
      ?.replaceAll("_", "") ?? Number.NaN,
  );
};

describe("the stop window of a person's interrupt", () => {
  it("leaves the stop, the teardown and 5 s for a slow host inside the SDK's deadline, so the Node answers first", async () => {
    expect(STOP_WINDOW_MS + STOP_TEARDOWN_MS + 5000).toBeLessThanOrEqual(
      await sdkInterruptDeadline(),
    );
  });
});

describe("a Codex Session that names its model", () => {
  it("names the model when Codex finds no provider for it", async () => {
    const { dependencies, harness } = await setup("unknown-model");
    const base = activation(harness.root);
    const failure = await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: {
            ...base,
            executor: { ...base.executor, model: "gpt-5.5" },
          },
          dependencies,
        }).pipe(
          Effect.flatMap((conversation) =>
            conversation.prompt({
              message: "Reply OK.",
              requestId: "codex.turn.model",
              turnId: "turn_01",
            }),
          ),
          Effect.flatMap(failureOf),
        ),
      ),
    );
    expect(failure.failure).toEqual({
      code: "model_rejected",
      message:
        "The model provider does not serve model 'gpt-5.5'. Pick a model the account serves.",
    });
  });
});
