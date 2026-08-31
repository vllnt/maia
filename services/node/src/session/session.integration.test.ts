import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  receiptGetResultSchema,
  sessionEventsListResultSchema,
  sessionListResultSchema,
  sessionSchema,
  sessionShowResultSchema,
} from "@maiaos/protocol";
import * as Predicate from "effect/Predicate";
import { expect, it } from "vitest";

import {
  type BuiltSessionNode,
  builtSessionTestBudgetMs,
  describeStrongBuiltSession,
  mapSequentially,
  parseBuiltSessionResult,
  runBuiltSessionCli,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
} from "./testing/built-session-node.js";

const PROCESS_DEADLINE_MS = 8000;
const PROCESS_MAX_OUTPUT_BYTES = 64 * 1024;

const startNode = async (
  root?: string,
  dropMutationResponse = false,
): Promise<BuiltSessionNode> =>
  startBuiltSessionNode({
    dropMutationResponse,
    root: root ?? (await mkdtemp(join(tmpdir(), "maia-session-"))),
  });

const initializeGitRepository = async (parent: string): Promise<string> => {
  const path = join(parent, "repository");
  await mkdir(path, { mode: 0o700 });
  const run = (arguments_: readonly string[]): void => {
    const result = spawnSync("git", ["-C", path, ...arguments_], {
      encoding: "utf8",
      maxBuffer: PROCESS_MAX_OUTPUT_BYTES,
      timeout: PROCESS_DEADLINE_MS,
    });
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status, result.stderr).toBe(0);
  };
  run(["init", "--quiet"]);
  run(["config", "user.email", "maia@example.invalid"]);
  run(["config", "user.name", "Maia Integration"]);
  await writeFile(join(path, "README.md"), "# Maia\n", "utf8");
  run(["add", "README.md"]);
  run(["commit", "--quiet", "--message", "initial"]);
  return path;
};

describeStrongBuiltSession("built durable session ledger", () => {
  it(
    "recovers a dropped creation response and survives node restart",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 11,
        gitCommands: 5,
        shutdowns: 3,
        startups: 3,
      }),
    },
    async () => {
      const initial = await startNode();
      const repository = await initializeGitRepository(initial.root);
      const registered = await runBuiltSessionCli(initial, [
        "project",
        "add",
        repository,
        "--command-id",
        "command_session_project",
        "--json",
      ]);
      expect(registered.code, registered.stderr).toBe(0);
      const registration = parseBuiltSessionResult(registered.stdout);
      if (!Predicate.isObject(registration)) {
        throw new TypeError("The project registration summary is invalid.");
      }
      const projectId = registration.projectId;
      const workspaceId = registration.workspaceId;
      if (typeof projectId !== "string" || typeof workspaceId !== "string") {
        throw new TypeError(
          "The project registration identifiers are invalid.",
        );
      }
      const initialStatus = await runBuiltSessionCli(initial, [
        "status",
        "--json",
      ]);
      expect(initialStatus.code, initialStatus.stderr).toBe(0);
      expect(await shutdownBuiltSessionNode(initial)).toBe(0);

      const node = await startNode(initial.root, true);
      const commandId = "command_session_create";
      const createArguments = [
        "session",
        "create",
        workspaceId,
        "--runtime",
        "codex",
        "--command-id",
        commandId,
        "--json",
      ] as const;
      const dropped = await runBuiltSessionCli(node, createArguments);
      expect(dropped.code).toBe(76);
      expect(JSON.parse(dropped.stderr)).toMatchObject({
        ok: false,
        recovery: { commandId },
      });
      const receiptOutput = await runBuiltSessionCli(node, [
        "receipt",
        "show",
        commandId,
        "--json",
      ]);
      expect(receiptOutput.code, receiptOutput.stderr).toBe(0);
      const receipt = receiptGetResultSchema.parse(
        parseBuiltSessionResult(receiptOutput.stdout),
      );
      const session = sessionSchema.parse(receipt.result);
      expect(session).toMatchObject({ state: "idle", workspaceId });

      const replay = await runBuiltSessionCli(node, createArguments);
      expect(replay.code, replay.stderr).toBe(0);
      expect(parseBuiltSessionResult(replay.stdout)).toMatchObject({
        delivery: "duplicate",
        sessionId: session.id,
      });
      const commands = [
        ["session", "list", "--project", projectId, "--json"],
        ["session", "show", session.id, "--json"],
        ["session", "events", session.id, "--json"],
      ] as const;
      const results = await mapSequentially(commands, (arguments_) =>
        runBuiltSessionCli(node, arguments_),
      );
      results.forEach((result) => {
        expect(result.code, result.stderr).toBe(0);
      });
      expect(
        sessionListResultSchema.parse(
          parseBuiltSessionResult(results[0]?.stdout ?? ""),
        ),
      ).toMatchObject({ items: [{ id: session.id }] });
      expect(
        sessionShowResultSchema.parse(
          parseBuiltSessionResult(results[1]?.stdout ?? ""),
        ),
      ).toEqual({ method: "session.show", session });
      expect(
        sessionEventsListResultSchema.parse(
          parseBuiltSessionResult(results[2]?.stdout ?? ""),
        ),
      ).toMatchObject({
        headSessionCursor: "1",
        items: [{ eventType: "session.created", sessionCursor: "1" }],
      });
      const nodeStatus = await runBuiltSessionCli(node, ["status", "--json"]);
      expect(nodeStatus.code, nodeStatus.stderr).toBe(0);
      expect(await shutdownBuiltSessionNode(node)).toBe(0);

      const restarted = await startNode(node.root);
      const afterRestart = await runBuiltSessionCli(restarted, [
        "session",
        "show",
        session.id,
        "--json",
      ]);
      expect(afterRestart.code, afterRestart.stderr).toBe(0);
      expect(
        sessionShowResultSchema.parse(
          parseBuiltSessionResult(afterRestart.stdout),
        ),
      ).toEqual({ method: "session.show", session });
      const restartedStatus = await runBuiltSessionCli(restarted, [
        "status",
        "--json",
      ]);
      expect(restartedStatus.code, restartedStatus.stderr).toBe(0);
      expect(await shutdownBuiltSessionNode(restarted)).toBe(0);
    },
  );
});
