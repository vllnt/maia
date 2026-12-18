import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect, Ref } from "effect";
import { describe, expect, it } from "vitest";

import {
  buildPiRpcLaunchPlan,
  type PiRpcLaunchPlan,
} from "../../../harness/pi-rpc/contract/index.js";
import {
  makeAuthorizedPiRpcSessionOpener,
  probeAuthorizedPiRpcNoModel,
  resolveBundledPiRpcArtifact,
} from "../../../harness/pi-rpc/index.js";
import {
  fixture,
  managerLayer,
  supportsDarwinHost,
  waitForActiveCount,
} from "../../../testing/darwin-native-host.js";
import { makeNodeRuntimeError } from "../../errors/index.js";

import {
  hasAuthorizedSpawn,
  type PiRpcLaunchAuthorization,
  type ProcessResourceLaunchRequest,
  processResourceManagerAuthorizedSpawn,
} from "./contract/index.js";
import { ProcessResourceManager } from "./service.js";

const describeDarwin = supportsDarwinHost ? describe : describe.skip;
const sha = "0".repeat(64);

const sessionFileArguments = (
  arguments_: readonly string[],
  sessionFile: string,
): readonly string[] =>
  arguments_.flatMap((value, index) => {
    if (value === "--session-id") return ["--session", sessionFile];
    return arguments_[index - 1] === "--session-id" ? [] : [value];
  });

const piRpcDriverSource = String.raw`
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const arguments_ = process.argv.slice(2);
const valueAfter = (flag) => arguments_[arguments_.indexOf(flag) + 1];
const sessionId = valueAfter("--session-id");
const sessionDirectory = valueAfter("--session-dir");
const sessionFile = join(sessionDirectory, sessionId + ".jsonl");
let buffer = "";
let autoRetryEnabled = true;
let autoCompactionEnabled = true;
let sessionName = "maia-native-no-model-probe";
writeFileSync(sessionFile, "", { encoding: "utf8", mode: 0o600 });
const emit = (record) => {
  process.stdout.write(JSON.stringify(record) + "\n");
};
const respond = (request, data) => {
  emit({
    command: request.type,
    data,
    id: request.id,
    success: true,
    type: "response"
  });
};
const state = () => ({
  autoCompactionEnabled,
  followUpMode: "one-at-a-time",
  isCompacting: false,
  isStreaming: false,
  messageCount: 0,
  model: undefined,
  pendingMessageCount: 0,
  sessionFile,
  sessionId,
  sessionName,
  steeringMode: "one-at-a-time",
  thinkingLevel: "off"
});
const accept = (request) => {
  if (request.type === "set_auto_retry" && request.enabled === false) {
    autoRetryEnabled = false;
    respond(request);
    return;
  }
  if (request.type === "set_auto_compaction" && request.enabled === false && !autoRetryEnabled) {
    autoCompactionEnabled = false;
    respond(request);
    return;
  }
  if (request.type === "set_session_name" && !autoRetryEnabled && !autoCompactionEnabled) {
    sessionName = request.name;
    writeFileSync(sessionFile, JSON.stringify({ type: "session", name: sessionName }) + "\n", { encoding: "utf8", mode: 0o600 });
    emit({ name: sessionName, type: "session_info_changed" });
    respond(request);
    return;
  }
  if (request.type === "get_state" && !autoRetryEnabled && !autoCompactionEnabled) {
    respond(request, state());
    return;
  }
  process.exit(73);
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) accept(JSON.parse(line));
});
process.on("SIGTERM", () => process.exit(0));
setInterval(() => undefined, 1000);
`;

type PiRpcProbeRequest = ProcessResourceLaunchRequest & {
  readonly owner: ProcessResourceLaunchRequest["owner"] & {
    readonly commandId: string;
    readonly kind: "pi-rpc-probe";
    readonly sessionId: string;
  };
};

const request = (): PiRpcProbeRequest => ({
  arguments_: [
    "/private/tmp/pi-entry.js",
    "--mode",
    "rpc",
    "--session-dir",
    "/private/tmp/maia-pi-native/sessions",
    "--session-id",
    "pi_native_probe",
    "--no-tools",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-context-files",
    "--no-approve",
    "--offline",
  ],
  environment: {
    ["HOME"]: "/private/tmp/maia-pi-native/home",
    ["LANG"]: "C",
    ["LC_ALL"]: "C",
    ["NO_COLOR"]: "1",
    ["NODE_DISABLE_COMPILE_CACHE"]: "1",
    ["PI_CODING_AGENT_DIR"]: "/private/tmp/maia-pi-native/agent",
    ["PI_CODING_AGENT_SESSION_DIR"]: "/private/tmp/maia-pi-native/sessions",
    ["PI_OFFLINE"]: "1",
    ["PI_TELEMETRY"]: "0",
    ["TMPDIR"]: "/private/tmp/maia-pi-native/tmp",
  },
  executable: fixture.target.executablePath,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 10_000,
  },
  owner: {
    commandId: "command_pi_rpc_native",
    kind: "pi-rpc-probe",
    sessionId: "session_pi_rpc_native",
  },
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: fixture.root,
});

const authorization = (
  launchRequest: PiRpcProbeRequest,
  events: Ref.Ref<readonly string[]>,
): PiRpcLaunchAuthorization => ({
  artifact: {
    entryPath: "/private/tmp/pi-entry.js",
    entrySha256: sha,
    interpreterPath: fixture.target.executablePath,
    interpreterSha256: fixture.target.sha256,
    interpreterVersion: "24.22.1",
    packageClosureSha256: sha,
    packageName: "@mariozechner/pi-coding-agent",
    packageVersion: "0.1.0",
  },
  authorizationRevision: "pi_native_authorization_v1",
  fenceId: "pi_native_fence_v1",
  launchRequest,
  nativeSession: {
    activation: { kind: "fresh" },
    directory: "/private/tmp/maia-pi-native/sessions",
    id: "pi_native_probe",
  },
  onLaunchFailed: (reason) =>
    Ref.update(events, (current) => [...current, `launch:${reason}`]),
  onPreparedToStart: () =>
    Ref.update(events, (current) => [...current, "prepared:revalidated"]),
  onTreeSettled: (reason) =>
    Ref.update(events, (current) => [...current, `settled:${reason}`]),
  permitId: "pi_native_permit_v1",
  policy: {
    adapterVersion: "pi-rpc-v1",
    conversationPolicyRevision: "pi-conversation-offline-v1",
    vouchPolicyRevision: "pi-vouch-v1",
  },
});

const digest = async (path: string): Promise<string> =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

const planRequest = (
  plan: PiRpcLaunchPlan,
  commandId: string,
): PiRpcProbeRequest => ({
  arguments_: plan.arguments_,
  environment: plan.environment,
  executable: plan.executable,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 10_000,
  },
  owner: {
    commandId,
    kind: "pi-rpc-probe",
    sessionId: plan.activation.sessionId,
  },
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: plan.workingDirectory,
});

const planAuthorization = (input: {
  readonly events: Ref.Ref<readonly string[]>;
  readonly onPrepared: Effect.Effect<
    void,
    ReturnType<typeof makeNodeRuntimeError>
  >;
  readonly plan: PiRpcLaunchPlan;
  readonly request: PiRpcProbeRequest;
  readonly suffix: string;
}): PiRpcLaunchAuthorization => ({
  artifact: input.plan.artifact,
  authorizationRevision: `pi_native_authorization_${input.suffix}`,
  fenceId: `pi_native_fence_${input.suffix}`,
  launchRequest: input.request,
  nativeSession: {
    activation:
      input.plan.activation.kind === "fresh"
        ? { kind: "fresh" }
        : {
            kind: "resume",
            sessionFile: input.plan.activation.sessionFile,
          },
    directory: input.plan.sessionDirectory,
    id: input.plan.activation.sessionId,
  },
  onLaunchFailed: (reason) =>
    Ref.update(input.events, (current) => [...current, `launch:${reason}`]),
  onPreparedToStart: () =>
    input.onPrepared.pipe(
      Effect.andThen(
        Ref.update(input.events, (current) => [
          ...current,
          "prepared:revalidated",
        ]),
      ),
    ),
  onTreeSettled: (reason) =>
    Ref.update(input.events, (current) => [...current, `settled:${reason}`]),
  permitId: `pi_native_permit_${input.suffix}`,
  policy: {
    adapterVersion: "pi-rpc-v1",
    conversationPolicyRevision: "pi-conversation-offline-v1",
    vouchPolicyRevision: "pi-vouch-v1",
  },
});

const preparePrivateRoot = async (name: string): Promise<string> => {
  const root = join(fixture.root, name);
  await mkdir(root, { mode: 0o700 });
  return root;
};

const runtimeRoot = (nodePrivateRoot: string, sessionId: string): string =>
  join(nodePrivateRoot, "harness", "pi-rpc", sessionId);

describeDarwin("Pi RPC native manager primitives", () => {
  it("runs a no-model probe through PREPARED, tier 5, and truthful cleanup", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        ProcessResourceManager.use((manager) =>
          Effect.gen(function* () {
            if (!hasAuthorizedSpawn(manager)) {
              return yield* Effect.die("authorized spawn unavailable");
            }
            const events = yield* Ref.make<readonly string[]>([]);
            const launchRequest = request();
            const process_ = yield* manager[
              processResourceManagerAuthorizedSpawn
            ](launchRequest, { piRpc: authorization(launchRequest, events) });
            const exit = yield* process_.exit;
            yield* waitForActiveCount(manager, 0);
            return {
              capability: process_.capability,
              events: yield* Ref.get(events),
              exit,
            };
          }),
        ),
      ).pipe(Effect.provide(managerLayer())),
    );

    expect(result.capability).toMatchObject({
      survivorCleanup: { reason: "not_exposed", state: "unavailable" },
      tier: "cooperative_pi_rpc_conversation",
    });
    expect(result.events).toEqual([
      "prepared:revalidated",
      "settled:completed",
    ]);
    expect(result.exit).toMatchObject({ code: 65, state: "exited" });
  });

  it("reports cleanup_unknown when Pi session durable settlement fails", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        ProcessResourceManager.use((manager) =>
          Effect.gen(function* () {
            if (!hasAuthorizedSpawn(manager)) {
              return yield* Effect.die("authorized spawn unavailable");
            }
            const events = yield* Ref.make<readonly string[]>([]);
            const probeRequest = request();
            const sessionFile =
              "/private/tmp/maia-pi-native/sessions/pi_native_probe.jsonl";
            const sessionRequest = {
              ...probeRequest,
              arguments_: sessionFileArguments(
                probeRequest.arguments_,
                sessionFile,
              ),
              owner: {
                ...probeRequest.owner,
                kind: "pi-rpc-session" as const,
                workspaceId: "workspace_pi_native_session",
              },
            };
            const launchAuthorization: PiRpcLaunchAuthorization = {
              ...authorization(
                sessionRequest as unknown as PiRpcProbeRequest,
                events,
              ),
              artifact: {
                ...authorization(probeRequest, events).artifact,
                packageVersion: "1.0.0",
              },
              launchRequest: sessionRequest,
              nativeSession: {
                activation: { kind: "fresh", sessionFile },
                directory: "/private/tmp/maia-pi-native/sessions",
                id: "pi_native_probe",
              },
              onTreeSettled: (reason) =>
                Ref.update(events, (current) => [
                  ...current,
                  `settled:${reason}`,
                ]).pipe(
                  Effect.andThen(
                    Effect.fail(
                      makeNodeRuntimeError(
                        "storage_failed",
                        "durable Pi permit settlement failed",
                      ),
                    ),
                  ),
                ),
            };
            const process_ = yield* manager[
              processResourceManagerAuthorizedSpawn
            ](sessionRequest, { piRpc: launchAuthorization });
            if (process_.control !== "process") {
              return yield* Effect.die("ordinary process unavailable");
            }
            yield* process_.exit;
            const cleanup = yield* process_.terminate;
            const health = yield* manager.health;
            return {
              cleanup,
              events: yield* Ref.get(events),
              health,
            };
          }),
        ),
      ).pipe(Effect.provide(managerLayer())),
    );

    expect(result.cleanup).toEqual({
      reason: "cleanup_unknown",
      state: "unknown",
    });
    expect(result.events).toEqual([
      "prepared:revalidated",
      "settled:completed",
      "settled:cleanup_unknown",
    ]);
    expect(result.health).toMatchObject({
      cleanupUnknownTrees: 1,
      fencedTrees: 1,
      nextStep: "inspect_cleanup_unknown",
      pressure: "cleanup_unknown",
    });
  });

  it("runs the managed no-model probe through the native helper", async () => {
    const entryPath = join(fixture.root, "pi-rpc-driver.mjs");
    await writeFile(entryPath, piRpcDriverSource, { mode: 0o600 });
    const nodePrivateRoot = await preparePrivateRoot("pi-rpc-probe-private");
    const sessionId = "pi_native_managed_probe";
    const plan = buildPiRpcLaunchPlan({
      activation: { kind: "fresh", sessionId },
      artifact: {
        entryPath,
        entrySha256: await digest(entryPath),
        interpreterPath: process.execPath,
        interpreterSha256: await digest(process.execPath),
        interpreterVersion: "24.22.1",
        packageClosureSha256: sha,
        packageName: "@earendil-works/pi-coding-agent",
        packageVersion: "0.0.0-test",
      },
      nodePrivateRoot,
      workingDirectory: runtimeRoot(nodePrivateRoot, sessionId),
    });
    const launchRequest = planRequest(plan, "command_pi_rpc_managed_native");

    const result = await Effect.runPromise(
      ProcessResourceManager.use((manager) =>
        Effect.gen(function* () {
          const events = yield* Ref.make<readonly string[]>([]);
          const authorization_ = planAuthorization({
            events,
            onPrepared: Effect.tryPromise({
              catch: () =>
                makeNodeRuntimeError(
                  "path_invalid",
                  "The Pi RPC test entry changed before START.",
                ),
              try: async () => {
                if ((await digest(entryPath)) !== plan.artifact.entrySha256) {
                  throw new TypeError("entry changed");
                }
              },
            }),
            plan,
            request: launchRequest,
            suffix: "managed",
          });
          const observation = yield* probeAuthorizedPiRpcNoModel({
            authorization: authorization_,
            launchPlan: plan,
            manager,
          });
          yield* waitForActiveCount(manager, 0);
          return { events: yield* Ref.get(events), observation };
        }),
      ).pipe(Effect.provide(managerLayer())),
    );

    expect(result).toEqual({
      events: ["prepared:revalidated", "settled:completed"],
      observation: {
        autoCompactionEnabled: false,
        autoRetryEnabled: false,
        modelTurnStarted: false,
        runtime: "pi-rpc",
        state: "compatible",
      },
    });
    expect(existsSync(runtimeRoot(nodePrivateRoot, sessionId))).toBe(false);
  });

  it("probes official Pi --mode rpc through the native helper", async () => {
    const artifact = resolveBundledPiRpcArtifact();
    const nodePrivateRoot = await preparePrivateRoot("pi-rpc-official-probe");
    await chmod(nodePrivateRoot, 0o700);
    const sessionId = "pi_native_official_probe";
    const plan = buildPiRpcLaunchPlan({
      activation: { kind: "fresh", sessionId },
      artifact,
      nodePrivateRoot,
      workingDirectory: runtimeRoot(nodePrivateRoot, sessionId),
    });
    const launchRequest = planRequest(plan, "command_pi_rpc_official_native");
    const result = await Effect.runPromise(
      ProcessResourceManager.use((manager) =>
        Effect.gen(function* () {
          const events = yield* Ref.make<readonly string[]>([]);
          const observation = yield* probeAuthorizedPiRpcNoModel({
            authorization: planAuthorization({
              events,
              onPrepared: Effect.void,
              plan,
              request: launchRequest,
              suffix: "official",
            }),
            launchPlan: plan,
            manager,
          });
          yield* waitForActiveCount(manager, 0);
          return { events: yield* Ref.get(events), observation };
        }),
      ).pipe(Effect.provide(managerLayer())),
    );
    expect(result).toEqual({
      events: ["prepared:revalidated", "settled:completed"],
      observation: {
        autoCompactionEnabled: false,
        autoRetryEnabled: false,
        modelTurnStarted: false,
        runtime: "pi-rpc",
        state: "compatible",
      },
    });
  });

  it("PROOF ONLY: times the official Pi probe and Pi's own handshake", async () => {
    const artifact = resolveBundledPiRpcArtifact();
    const timeRun = (run: number) =>
      Effect.gen(function* () {
        const nodePrivateRoot = yield* Effect.promise(() =>
          preparePrivateRoot(`pi-rpc-proof-${String(run)}`),
        );
        yield* Effect.promise(() => chmod(nodePrivateRoot, 0o700));
        const sessionId = `pi_native_proof_${String(run)}`;
        const plan = buildPiRpcLaunchPlan({
          activation: { kind: "fresh", sessionId },
          artifact,
          nodePrivateRoot,
          workingDirectory: runtimeRoot(nodePrivateRoot, sessionId),
        });
        const launchRequest = planRequest(
          plan,
          `command_pi_rpc_proof_${String(run)}`,
        );
        const started = performance.now();
        const exit = yield* Effect.exit(
          ProcessResourceManager.use((manager) =>
            Effect.gen(function* () {
              const events = yield* Ref.make<readonly string[]>([]);
              yield* probeAuthorizedPiRpcNoModel({
                authorization: planAuthorization({
                  events,
                  onPrepared: Effect.void,
                  plan,
                  request: launchRequest,
                  suffix: `proof${String(run)}`,
                }),
                launchPlan: plan,
                manager,
              });
              yield* waitForActiveCount(manager, 0);
            }),
          ).pipe(Effect.provide(managerLayer())),
        );
        const probe = `${exit._tag === "Success" ? "ok" : "FAIL"} ${String(Math.round(performance.now() - started))}`;
        const directId = `${sessionId}_direct`;
        const direct = buildPiRpcLaunchPlan({
          activation: { kind: "fresh", sessionId: directId },
          artifact,
          nodePrivateRoot,
          workingDirectory: runtimeRoot(nodePrivateRoot, directId),
        });
        yield* Effect.promise(() =>
          Promise.all(
            [
              direct.workingDirectory,
              direct.agentDirectory,
              direct.homeDirectory,
              direct.sessionDirectory,
              direct.temporaryDirectory,
            ].map((directory) =>
              mkdir(directory, { mode: 0o700, recursive: true }),
            ),
          ),
        );
        const handshake = yield* Effect.promise(
          () =>
            new Promise<string>((resolve) => {
              const spawned = performance.now();
              const child = spawn(direct.executable, [...direct.arguments_], {
                cwd: direct.workingDirectory,
                env: { ...direct.environment },
                stdio: ["pipe", "pipe", "ignore"],
              });
              let output = "";
              child.stdout.on("data", (chunk: Buffer) => {
                output += chunk.toString("utf8");
                if (output.includes('"get_state"')) {
                  resolve(String(Math.round(performance.now() - spawned)));
                  child.kill();
                }
              });
              child.on("exit", () => {
                resolve("exited");
              });
              child.stdin.write(
                `${JSON.stringify({ id: "proof", type: "get_state" })}\n`,
              );
            }),
        );
        return { handshake, probe };
      });
    const runs = await Effect.runPromise(
      Effect.forEach(
        Array.from({ length: 8 }, (_, run) => run),
        timeRun,
        { concurrency: 1 },
      ),
    );
    console.info(
      `PI PROOF probe through the helper (ms): ${runs.map((run) => run.probe).join(", ")}`,
    );
    console.info(
      `PI PROOF Pi spawn to get_state (ms): ${runs.map((run) => run.handshake).join(", ")}`,
    );
    expect(runs).toHaveLength(8);
  }, 180_000);

  it("opens an official Pi session through the native helper", async () => {
    const nodePrivateRoot = await preparePrivateRoot("pi-rpc-official-session");
    await chmod(nodePrivateRoot, 0o700);
    const sessionId = "session_native_official";
    const result = await Effect.runPromise(
      Effect.scoped(
        ProcessResourceManager.use((manager) =>
          Effect.gen(function* () {
            const conversation = yield* makeAuthorizedPiRpcSessionOpener({
              manager,
            })({
              activation: {
                activationAttemptId: "launching:native-official",
                commandId: "command_pi_rpc_official_session",
                nodePrivateRoot,
                onFailed: () => Effect.void,
                onStarted: () => Effect.void,
                provider: {
                  model: "openai-codex/gpt-5.4",
                  poolId: "openai-codex",
                  providerId: "openai-codex",
                },
                request: { kind: "start" },
                sessionId,
                turns: {
                  beforeDispatch: () => Effect.void,
                  claimNext: () => Effect.sync((): undefined => undefined),
                  onCompleted: () => Effect.void,
                  onFailed: () => Effect.void,
                  onInterrupted: () => Effect.void,
                  onStarted: () => Effect.void,
                },
                workingDirectory: nodePrivateRoot,
                workspaceId: "workspace_pi_rpc_official",
              },
            });
            const state = yield* conversation.getState;
            return {
              autoCompactionEnabled: state.autoCompactionEnabled,
              isStreaming: state.isStreaming,
              privateSessionFile:
                conversation.activation.sessionFile.startsWith(
                  join(nodePrivateRoot, "harness", "pi-rpc", sessionId),
                ),
              sessionId,
              stateSessionId: state.sessionId,
            };
          }),
        ),
      ).pipe(Effect.provide(managerLayer())),
    );
    expect(result.autoCompactionEnabled).toBe(false);
    expect(result.isStreaming).toBe(false);
    expect(result.privateSessionFile).toBe(true);
    expect(result.stateSessionId).toBe(sessionId);
  });
});
