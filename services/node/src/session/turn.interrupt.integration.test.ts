import { access, readFile, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/local-ipc";
import {
  sessionShowResultSchema,
  turnInterruptResultSchema,
  turnShowResultSchema,
} from "@maiaos/protocol";
import { connectLocalNode } from "@maiaos/sdk/node";
import * as Predicate from "effect/Predicate";
import { afterAll, expect, it } from "vitest";

import {
  removeSessionActivationBarrier,
  waitForSessionActivationBarrier,
  waitForSessionTestFile,
  waitForSessionTurnRunningBarrier,
} from "./testing/activation-waiter.js";
import {
  type BuiltSessionNode,
  builtSessionTestBudgetMs,
  crashBuiltSessionNode,
  createOwnedBuiltSessionRoot,
  describeBuiltSessionNode,
  describeTurnSourceCandidateBuiltSession,
  disposeTurnSourceCandidateTestExecutables,
  inspectOwnedBuiltSessionTemporary,
  listBuiltSessionTemporaryOccupants,
  listOwnedBuiltSessionTemporaries,
  mapSequentially,
  parseBuiltSessionResult,
  reapOwnedBuiltSessionRoot,
  releaseOwnedBuiltSessionTemporary,
  removeOwnedBuiltSessionTemporary,
  retainOwnedBuiltSessionTemporary,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
  startParkedBuiltSessionNode,
} from "./testing/built-session-node.js";
import { createBuiltIdleSession } from "./testing/session-fixture.js";
import {
  acknowledgeTurnInterrupt,
  claimPreparedTurnInterrupt,
  prepareTurnInterrupt,
  readTurnInterrupt,
} from "./turn/storage/interrupt.js";
import { turnInterruptRequestDigest } from "./turn/storage/request-digest.js";

const ACTOR_ID = "actor_local_user";
const PRIVATE_STORAGE_FIELD_PATTERN =
  /nativeRequired|persistPhase|"phase"|runtimeTurnId|threadId/u;
const WRITE_LOG_NAME = "codex-writes.jsonl";

const DRIVER_SOURCE = `
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const writesPath = join(dirname(fileURLToPath(import.meta.url)), "${WRITE_LOG_NAME}");
const recordWrite = (value) => {
  appendFileSync(writesPath, JSON.stringify(value) + "\\n", { encoding: "utf8" });
};
const running = { id: "0198-turn", items: [], itemsView: "full", status: "inProgress", error: null, startedAt: 1, completedAt: null, durationMs: null };
let buffer = "";
let initialized = false;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const value = JSON.parse(line);
    recordWrite(value);
    if (value.method === "initialize") {
      process.stdout.write(JSON.stringify({ id: 0, result: { codexHome: "/private/codex", platformFamily: "unix", platformOs: "macos", userAgent: "maia_node/0.147.0 (test)" } }) + "\\n");
      continue;
    }
    if (value.method === "initialized") {
      initialized = true;
      continue;
    }
    if (value.method === "account/read") {
      if (!initialized) process.exit(5);
      process.stdout.write(JSON.stringify({ id: 1, result: { account: null, requiresOpenaiAuth: true } }) + "\\n");
      continue;
    }
    if (value.method === "thread/name/set") {
      if (value.id !== 3 || !value.params?.name?.startsWith("Maia session session_") || value.params?.threadId !== "runtime_thread_01") process.exit(6);
      process.stdout.write(JSON.stringify({ id: 3, result: {} }) + "\\n");
      continue;
    }
    if (value.method === "turn/start") {
      if (value.id !== 4 || value.params?.threadId !== "runtime_thread_01" || value.params?.input?.[0]?.type !== "text") process.exit(8);
      process.stdout.write(JSON.stringify({ method: "turn/started", params: { threadId: "runtime_thread_01", turn: running } }) + "\\n");
      process.stdout.write(JSON.stringify({ id: 4, result: { turn: running } }) + "\\n");
      continue;
    }
    if (value.method === "turn/interrupt") {
      if (value.id !== 5 || value.params?.threadId !== "runtime_thread_01" || value.params?.turnId !== "0198-turn") process.exit(11);
      process.stdout.write(JSON.stringify({ id: 5, result: {} }) + "\\n");
      continue;
    }
    if (value.method !== "thread/start" && value.method !== "thread/resume") continue;
    if (value.method === "thread/start" && (value.params?.approvalPolicy !== "never" || value.params?.sandbox !== "read-only")) process.exit(7);
    const threadId = value.method === "thread/resume" ? value.params?.threadId : "runtime_thread_01";
    const result = {
      approvalPolicy: "never",
      approvalsReviewer: "user",
      cwd: value.params?.cwd ?? process.cwd(),
      model: "gpt-5.6",
      modelProvider: "openai",
      sandbox: { type: "readOnly" },
      thread: {
        cliVersion: "0.147.0",
        createdAt: 1,
        cwd: value.params?.cwd ?? process.cwd(),
        ephemeral: false,
        id: threadId,
        modelProvider: "openai",
        preview: "",
        sessionId: "runtime_session_01",
        source: "appServer",
        status: { type: "idle" },
        turns: [],
        updatedAt: 1
      }
    };
    process.stdout.write(JSON.stringify({ id: 2, result }) + "\\n");
  }
});
setInterval(() => undefined, 1000);
`;

const requireSuccessfulCli = (
  node: BuiltSessionNode,
  output: Awaited<ReturnType<typeof runBuiltSessionCli>>,
): unknown => {
  if (output.code !== 0) {
    throw new Error(`${output.stderr}\n${describeBuiltSessionNode(node)}`);
  }
  return parseBuiltSessionResult(output.stdout);
};

const writeHeldPromptDriver = async (root: string): Promise<string> => {
  const driverPath = join(root, "codex-driver.mjs");
  await writeFile(driverPath, DRIVER_SOURCE, {
    encoding: "utf8",
    mode: 0o600,
  });
  return driverPath;
};

const startDefineGatedNode = (
  root: string,
  driverPath: string,
): Promise<BuiltSessionNode> =>
  startBuiltSessionNode({
    activationBarrier: true,
    codexDriver: driverPath,
    root,
    turnBarrier: true,
    turnSourceCandidateTestEntries: true,
  });

const showSession = async (node: BuiltSessionNode, sessionId: string) => {
  const output = await runBuiltSessionCli(node, [
    "session",
    "show",
    sessionId,
    "--json",
  ]);
  return sessionShowResultSchema.parse(requireSuccessfulCli(node, output));
};

const startReadySession = async (
  node: BuiltSessionNode,
  sessionId: string,
  commandPrefix: string,
): Promise<void> => {
  const started = await runBuiltSessionCli(node, [
    "session",
    "start",
    sessionId,
    "--expected-revision",
    "1",
    "--command-id",
    `${commandPrefix}_start`,
    "--json",
  ]);
  expect(started.code, started.stderr).toBe(0);
  await waitForSessionActivationBarrier(node, sessionId);
  await removeSessionActivationBarrier(node, sessionId);
};

const sendHeldTurn = async (
  node: BuiltSessionNode,
  sessionId: string,
  commandId: string,
): Promise<string> => {
  const shown = await showSession(node, sessionId);
  const sent = await runBuiltSessionCli(
    node,
    [
      "turn",
      "send",
      sessionId,
      "--prompt-stdin",
      "--expected-revision",
      shown.session.revision,
      "--command-id",
      commandId,
      "--json",
    ],
    "hold-prompt",
  );
  const result = requireSuccessfulCli(node, sent);
  if (!Predicate.isObject(result) || typeof result.turnId !== "string") {
    throw new TypeError("The built turn send result is invalid.");
  }
  await waitForSessionTurnRunningBarrier(node, result.turnId);
  return result.turnId;
};

const createWorkspaceSession = async (
  node: BuiltSessionNode,
  commandPrefix: string,
  workspaceId: string,
): Promise<string> => {
  const connection = await connectLocalNode({
    profile: "default",
    runtimeRootOverride: node.root,
  });
  const result = await connection.client.createSession(
    {
      commandId: `${commandPrefix}_create`,
      expectedRevision: "0",
      profile: "codex",
      runtime: "codex",
      workspaceId,
    },
    { messageId: `${commandPrefix}_create_request` },
  );
  return result.session.id;
};

const readWriteLog = async (root: string): Promise<readonly unknown[]> => {
  try {
    const encoded = await readFile(join(root, WRITE_LOG_NAME), "utf8");
    return encoded
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as unknown);
  } catch (error) {
    if (Predicate.isObject(error) && error.code === "ENOENT") return [];
    throw error;
  }
};

const nativeInterruptWrites = (
  writes: readonly unknown[],
): readonly unknown[] =>
  writes.filter(
    (record) =>
      Predicate.isObject(record) && record.method === "turn/interrupt",
  );

const expectNoPrivateStorageFields = (value: unknown): void => {
  expect(JSON.stringify(value)).not.toMatch(PRIVATE_STORAGE_FIELD_PATTERN);
};

const expectMissingPath = async (path: string): Promise<void> => {
  await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
};

const expectNoListener = (address: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = createConnection(address);
    const finish = (error?: Error): void => {
      socket.off("connect", onConnect);
      socket.off("error", onError);
      socket.destroy();
      if (error === undefined) {
        resolve();
        return;
      }
      reject(error);
    };
    const onConnect = (): void => {
      finish(new Error(`Unexpected listener at ${address}.`));
    };
    const onError = (error: NodeJS.ErrnoException): void => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
        finish();
        return;
      }
      finish(error);
    };
    socket.once("connect", onConnect);
    socket.once("error", onError);
  });

const openSessionDatabase = (runtimeDirectory: string): DatabaseSync =>
  new DatabaseSync(join(runtimeDirectory, "maia.sqlite"));

const usingOwnedSessionDatabase = async <TValue>(
  root: string,
  runtimeDirectory: string,
  use: (database: DatabaseSync) => TValue,
): Promise<TValue> => {
  await retainOwnedBuiltSessionTemporary(root);
  const database = openSessionDatabase(runtimeDirectory);
  try {
    return use(database);
  } finally {
    database.close();
    await releaseOwnedBuiltSessionTemporary(root);
  }
};

const disposeOwnedSessionRoot = async (root: string): Promise<void> => {
  await reapOwnedBuiltSessionRoot(root);
  await removeOwnedBuiltSessionTemporary(root);
  expect(listBuiltSessionTemporaryOccupants(root)).toEqual([]);
};

afterAll(async () => {
  const owned = listOwnedBuiltSessionTemporaries();
  await disposeTurnSourceCandidateTestExecutables();
  expect(
    listOwnedBuiltSessionTemporaries().filter((record) => !record.removed),
  ).toEqual([]);
  await Promise.all(
    owned.map(async (record) => {
      expect(inspectOwnedBuiltSessionTemporary(record.path)?.removed).toBe(
        true,
      );
      await expect(access(record.path)).rejects.toMatchObject({
        code: "ENOENT",
      });
    }),
  );
});

const seedLeftoverInterrupt = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly phase: "acknowledged" | "dispatching" | "prepared";
    readonly recordedAt: string;
    readonly turnId: string;
  },
): void => {
  const parameters = {
    commandId: input.commandId,
    expectedRevision: input.expectedRevision,
    turnId: input.turnId,
  };
  const prepared = prepareTurnInterrupt(
    database,
    {
      actorId: ACTOR_ID,
      parameters,
      requestDigest: turnInterruptRequestDigest(parameters),
    },
    input.recordedAt,
  );
  expect(prepared).toMatchObject({
    nativeRequired: true,
    phase: "prepared",
  });
  if (input.phase === "prepared") return;
  expect(
    claimPreparedTurnInterrupt(database, input.commandId, input.recordedAt),
  ).toMatchObject({ kind: "claimed" });
  if (input.phase === "dispatching") {
    expect(readTurnInterrupt(database, input.commandId)).toMatchObject({
      phase: "dispatching",
    });
    return;
  }
  expect(
    acknowledgeTurnInterrupt(database, input.commandId, input.recordedAt),
  ).toMatchObject({ phase: "acknowledged" });
};

describeTurnSourceCandidateBuiltSession(
  "built node-authorized Codex interrupt",
  () => {
    it(
      "persists, claims, and acknowledges one native interrupt without leaking private fields",
      {
        timeout: builtSessionTestBudgetMs({
          barrierWaits: 2,
          cliCalls: 6,
          idleSessions: 1,
          sdkCalls: 1,
          shutdowns: 1,
          startups: 1,
        }),
      },
      async () => {
        const root = await createOwnedBuiltSessionRoot();
        try {
          const driverPath = await writeHeldPromptDriver(root);
          const node = await startDefineGatedNode(root, driverPath);
          try {
            const { sessionId } = await createBuiltIdleSession(
              node,
              "command_interrupt",
            );
            await startReadySession(node, sessionId, "command_interrupt");
            const turnId = await sendHeldTurn(
              node,
              sessionId,
              "command_interrupt_send",
            );
            expect(nativeInterruptWrites(await readWriteLog(root))).toEqual([]);

            const shown = await showSession(node, sessionId);
            const interrupted = await runBuiltSessionCli(node, [
              "turn",
              "interrupt",
              turnId,
              "--expected-revision",
              shown.session.revision,
              "--command-id",
              "command_interrupt_running",
              "--json",
            ]);
            const compact = requireSuccessfulCli(node, interrupted);
            expect(compact).toMatchObject({
              delivery: "new",
              state: "running",
              turnId,
            });
            expect(
              Predicate.isObject(compact)
                ? Object.keys(compact).toSorted()
                : [],
            ).toEqual([
              "delivery",
              "receipt",
              "revision",
              "sessionId",
              "state",
              "turnId",
            ]);
            expectNoPrivateStorageFields(compact);
            expect(interrupted.stdout).not.toMatch(
              PRIVATE_STORAGE_FIELD_PATTERN,
            );

            const connection = await connectLocalNode({
              profile: "default",
              runtimeRootOverride: node.root,
            });
            const lossless = await connection.client.interruptTurn(
              {
                commandId: "command_interrupt_running",
                expectedRevision: shown.session.revision,
                turnId,
              },
              { messageId: "request_interrupt_duplicate" },
            );
            expect(turnInterruptResultSchema.parse(lossless)).toEqual(lossless);
            expect(Object.keys(lossless).toSorted()).toEqual([
              "delivery",
              "method",
              "receipt",
              "turn",
            ]);
            expect(lossless).not.toHaveProperty("nativeRequired");
            expect(lossless).not.toHaveProperty("phase");
            expect(lossless).not.toHaveProperty("runtimeTurnId");
            expect(lossless).toMatchObject({
              delivery: "duplicate",
              method: "turn.interrupt",
              turn: { id: turnId, state: "running" },
            });
            const nativeWrites = nativeInterruptWrites(
              await readWriteLog(root),
            );
            expect(nativeWrites).toHaveLength(1);
            expect(nativeWrites[0]).toMatchObject({
              id: 5,
              method: "turn/interrupt",
              params: { threadId: "runtime_thread_01", turnId: "0198-turn" },
            });
          } finally {
            expect(await shutdownBuiltSessionNode(node)).toBe(0);
          }
          await usingOwnedSessionDatabase(
            root,
            node.runtimeDirectory,
            (database) => {
              expect(
                readTurnInterrupt(database, "command_interrupt_running"),
              ).toMatchObject({
                nativeRequired: true,
                phase: "acknowledged",
                turn: { state: "running" },
              });
            },
          );
        } finally {
          await disposeOwnedSessionRoot(root);
        }
      },
    );

    it(
      "fences leftover prepared, dispatching, and acknowledged interrupts before first accept",
      {
        timeout: builtSessionTestBudgetMs({
          barrierWaits: 7,
          cliCalls: 19,
          crashWaits: 1,
          idleSessions: 1,
          sdkCalls: 2,
          shutdowns: 3,
          startups: 3,
        }),
      },
      async () => {
        const root = await createOwnedBuiltSessionRoot();
        try {
          const driverPath = await writeHeldPromptDriver(root);
          const first = await startDefineGatedNode(root, driverPath);
          const leftovers: readonly {
            readonly commandId: string;
            readonly expectedRevision: string;
            readonly phase: "acknowledged" | "dispatching" | "prepared";
            readonly sessionId: string;
            readonly turnId: string;
          }[] = await (async () => {
            try {
              const idle = await createBuiltIdleSession(
                first,
                "command_leftover",
              );
              const secondSessionId = await createWorkspaceSession(
                first,
                "command_leftover_b",
                idle.workspaceId,
              );
              const thirdSessionId = await createWorkspaceSession(
                first,
                "command_leftover_c",
                idle.workspaceId,
              );
              const sessions = [
                {
                  commandPrefix: "command_leftover_a",
                  phase: "prepared" as const,
                  sessionId: idle.sessionId,
                },
                {
                  commandPrefix: "command_leftover_b",
                  phase: "dispatching" as const,
                  sessionId: secondSessionId,
                },
                {
                  commandPrefix: "command_leftover_c",
                  phase: "acknowledged" as const,
                  sessionId: thirdSessionId,
                },
              ];
              return await mapSequentially(sessions, async (session) => {
                await startReadySession(
                  first,
                  session.sessionId,
                  session.commandPrefix,
                );
                const turnId = await sendHeldTurn(
                  first,
                  session.sessionId,
                  `${session.commandPrefix}_send`,
                );
                const shown = await showSession(first, session.sessionId);
                return {
                  commandId: `${session.commandPrefix}_interrupt`,
                  expectedRevision: shown.session.revision,
                  phase: session.phase,
                  sessionId: session.sessionId,
                  turnId,
                };
              });
            } finally {
              expect(await shutdownBuiltSessionNode(first)).toBe(0);
            }
          })();

          await usingOwnedSessionDatabase(
            root,
            first.runtimeDirectory,
            (database) => {
              leftovers.forEach((leftover, index) => {
                seedLeftoverInterrupt(database, {
                  ...leftover,
                  recordedAt: `2026-08-15T12:00:0${String(index)}.000Z`,
                });
              });
              expect(
                leftovers.map(
                  (leftover) =>
                    readTurnInterrupt(database, leftover.commandId).phase,
                ),
              ).toEqual(["prepared", "dispatching", "acknowledged"]);
            },
          );
          expect(nativeInterruptWrites(await readWriteLog(root))).toEqual([]);

          const parked = await startParkedBuiltSessionNode({
            activationBarrier: true,
            codexDriver: driverPath,
            root,
            runtimeDirectory: first.runtimeDirectory,
            turnBarrier: true,
            turnSourceCandidateTestEntries: true,
          });
          try {
            await waitForSessionTestFile(
              parked,
              "reconciliation-admission.barrier",
            );
            const location = resolveCurrentLocalNodeProfileLocation({
              profile: "default",
              runtimeRootOverride: parked.root,
            });
            await expectMissingPath(location.endpointAddress);
            await expectMissingPath(location.controlEndpointAddress);
            await expectMissingPath(location.connectionDescriptorPath);
            await expectMissingPath(
              join(location.runtimeDirectory, "session-reconciliation.barrier"),
            );
            await expectNoListener(location.endpointAddress);
            await expectNoListener(location.controlEndpointAddress);
          } finally {
            expect(await crashBuiltSessionNode(parked)).toBeNull();
          }

          await usingOwnedSessionDatabase(
            root,
            first.runtimeDirectory,
            (unfenced) => {
              expect(
                leftovers.map(
                  (leftover) =>
                    readTurnInterrupt(unfenced, leftover.commandId).phase,
                ),
              ).toEqual(["prepared", "dispatching", "acknowledged"]);
            },
          );

          const restarted = await startDefineGatedNode(root, driverPath);
          try {
            await mapSequentially(leftovers, async (leftover) => {
              const shown = await runBuiltSessionCli(restarted, [
                "turn",
                "show",
                leftover.turnId,
                "--json",
              ]);
              const shownResult = requireSuccessfulCli(restarted, shown);
              expect(shownResult).toMatchObject({
                turn: {
                  failureReason: "runtime_exited",
                  id: leftover.turnId,
                  state: "outcome-unknown",
                },
              });
              expectNoPrivateStorageFields(shownResult);

              const interrupted = await runBuiltSessionCli(restarted, [
                "turn",
                "interrupt",
                leftover.turnId,
                "--expected-revision",
                leftover.expectedRevision,
                "--command-id",
                leftover.commandId,
                "--json",
              ]);
              const compact = requireSuccessfulCli(restarted, interrupted);
              expect(compact).toMatchObject({
                state: "outcome-unknown",
                turnId: leftover.turnId,
              });
              expectNoPrivateStorageFields(compact);
            });

            const connection = await connectLocalNode({
              profile: "default",
              runtimeRootOverride: restarted.root,
            });
            const [firstLeftover] = leftovers;
            if (firstLeftover === undefined) {
              throw new Error("Expected leftover interrupt fixtures.");
            }
            const shown = await connection.client.showTurn(
              { turnId: firstLeftover.turnId },
              { messageId: "request_leftover_show" },
            );
            expect(turnShowResultSchema.parse(shown)).toMatchObject({
              turn: {
                failureReason: "runtime_exited",
                state: "outcome-unknown",
              },
            });
            expect(shown).not.toHaveProperty("phase");
            const interrupted = await connection.client.interruptTurn(
              {
                commandId: firstLeftover.commandId,
                expectedRevision: firstLeftover.expectedRevision,
                turnId: firstLeftover.turnId,
              },
              { messageId: "request_leftover_interrupt" },
            );
            expect(turnInterruptResultSchema.parse(interrupted)).toEqual(
              interrupted,
            );
            expect(interrupted).not.toHaveProperty("nativeRequired");
            expect(interrupted).not.toHaveProperty("phase");
            expect(interrupted.turn.state).toBe("outcome-unknown");

            expect(nativeInterruptWrites(await readWriteLog(root))).toEqual([]);
          } finally {
            expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
          }
        } finally {
          await disposeOwnedSessionRoot(root);
        }
      },
    );
  },
);
