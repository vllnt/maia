import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { describe, expect, vi } from "vitest";

import { grantConnectionToProject } from "../../testing/connection-access.js";
import { sessionGrantFixture } from "../../testing/session-grants.js";
import { executeDiscoveryRequest, sdkClaudeSessionStore } from "../index.js";
import { codexThread, writeClaudeSession } from "../testing/fixtures.js";
import { scriptedCodexStore } from "../testing/harness.js";

/** A Codex thread file holding `threadId` with one reply. */
const threadFile = (threadId: string, reply: string) =>
  JSON.stringify({
    items: { [threadId]: [{ id: "r1", text: reply, type: "agentMessage" }] },
    threads: [
      codexThread({ cwd: "/work/app", id: threadId, updatedAt: 1_790_000_000 }),
    ],
  });

const scratch = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-history-"))),
  (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
);

/**
 * A Node with a started Codex Session on a Maia-managed account, the
 * discovery request services over it, and the Session's native thread.
 */
const accountNode = Effect.gen(function* () {
  const fixture = yield* sessionGrantFixture;
  const root = yield* scratch;
  const fileSystem = yield* FileSystem.FileSystem;
  const services = {
    claude: sdkClaudeSessionStore,
    codex: yield* Effect.promise(() => scriptedCodexStore(root, fileSystem)),
    database: fixture.database,
    fileSystem,
    profile: "test",
  };
  const onAccount = (connectionId: string, nativeId?: string) =>
    Effect.gen(function* () {
      const created = yield* fixture.create({ connectionId });
      yield* fixture.start(created.session.id);
      yield* fixture.ready(created.session.id, nativeId);
      const identity = yield* fixture.database.readSessionNativeIdentity(
        created.session.id,
      );
      return { identity, sessionId: created.session.id };
    });
  return { fixture, onAccount, root, services };
}).pipe(Effect.provide(NodeFileSystem.layer));

const historyOf = (
  services: Effect.Success<typeof accountNode>["services"],
  sessionId: string,
) =>
  executeDiscoveryRequest(services, {
    method: "session.history.read",
    parameters: { limit: 10, target: { kind: "session", sessionId } },
  }).pipe(
    Effect.flatMap((result) =>
      result.method === "session.history.read"
        ? Effect.succeed(result.messages.map(({ text }) => text))
        : Effect.die("A history page was expected."),
    ),
  );

/** The text and the Maia turn of each message a Session's history read returns. */
const namedHistoryOf = (
  services: Effect.Success<typeof accountNode>["services"],
  sessionId: string,
) =>
  executeDiscoveryRequest(services, {
    method: "session.history.read",
    parameters: { limit: 10, target: { kind: "session", sessionId } },
  }).pipe(
    Effect.flatMap((result) =>
      result.method === "session.history.read"
        ? Effect.succeed(
            result.messages.map(({ text, turnId }) => ({ text, turnId })),
          )
        : Effect.die("A history page was expected."),
    ),
  );

/** Sends a turn to a ready Session and dispatches it, as the scheduler does before the executor answers. */
const dispatchedTurn = Effect.fn("dispatchedTurn")(function* (
  fixture: Effect.Success<typeof accountNode>["fixture"],
  sessionId: string,
) {
  const { session } = yield* fixture.database.showSession(sessionId);
  const { turn } = yield* fixture.send(sessionId, session.revision);
  yield* fixture.database.claimNextQueuedTurn(sessionId);
  return turn.id;
});

describe("a history read racing the turn's native key save (FORK-TURNID)", () => {
  it.effect(
    "names the dispatching turn on a Codex reply read before its native key is saved, and the same turn once the key is saved",
    () =>
      Effect.gen(function* () {
        const node = yield* accountNode;
        const work = yield* node.fixture.connect("codex-work");
        const { identity, sessionId } = yield* node.onAccount(work);
        if (
          identity?.account.kind !== "maia-managed" ||
          identity.nativeId === undefined
        )
          return yield* Effect.die(
            "The Session runs on a Maia-managed account.",
          );
        const { database } = node.fixture;
        const first = yield* dispatchedTurn(node.fixture, sessionId);
        yield* database.markTurnRunning({
          nativeTurnId: "turn_0",
          runtimeTurnId: "runtime_first",
          turnId: first,
        });
        yield* database.completeTurn({
          responseText: "First answer.",
          turnId: first,
        });
        const second = yield* dispatchedTurn(node.fixture, sessionId);
        // Codex keeps a paginated thread's items one turn per page, keyed turn_<page>.
        const folder = identity.account.path;
        const thread = identity.nativeId;
        yield* Effect.promise(async () => {
          await mkdir(folder, { recursive: true });
          await writeFile(
            join(folder, "threads.json"),
            JSON.stringify({
              items: {
                [thread]: [
                  { id: "a1", text: "First answer.", type: "agentMessage" },
                  { id: "b1", text: "Second answer.", type: "agentMessage" },
                ],
              },
              threads: [
                codexThread({
                  cwd: "/work/app",
                  historyMode: "paginated",
                  id: thread,
                  updatedAt: 1_790_000_000,
                }),
              ],
            }),
          );
        });
        const named = [
          { text: "First answer.", turnId: first },
          { text: "Second answer.", turnId: second },
        ];

        expect(yield* namedHistoryOf(node.services, sessionId)).toEqual(named);
        yield* database.markTurnRunning({
          nativeTurnId: "turn_1",
          runtimeTurnId: "runtime_second",
          turnId: second,
        });
        expect(yield* namedHistoryOf(node.services, sessionId)).toEqual(named);
      }).pipe(Effect.scoped),
  );
});

describe("a Session's history on its own account (HISTORY-ACCOUNT)", () => {
  it.effect(
    "reads a Codex Session on a Maia-managed account from that account's folder, not the user's or another account's",
    () =>
      Effect.gen(function* () {
        const node = yield* accountNode;
        const work = yield* node.fixture.connect("codex-work");
        const other = yield* node.fixture.connect("codex-other");
        const { identity, sessionId } = yield* node.onAccount(work);
        const { identity: otherIdentity } = yield* node.onAccount(other);
        if (
          identity?.account.kind !== "maia-managed" ||
          otherIdentity?.account.kind !== "maia-managed" ||
          identity.nativeId === undefined
        )
          return yield* Effect.die(
            "Both Sessions run on Maia-managed accounts.",
          );
        const thread = identity.nativeId;
        const workFolder = identity.account.path;
        const otherFolder = otherIdentity.account.path;
        yield* Effect.promise(async () => {
          await mkdir(workFolder, { recursive: true });
          await mkdir(otherFolder, { recursive: true });
          await writeFile(
            join(workFolder, "threads.json"),
            threadFile(thread, "From the work account."),
          );
          await writeFile(
            join(otherFolder, "threads.json"),
            threadFile(thread, "From another account."),
          );
          await writeFile(
            join(node.root, "codex.json"),
            threadFile(thread, "From the user's own account."),
          );
        });

        expect(yield* historyOf(node.services, sessionId)).toEqual([
          "From the work account.",
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reads a Claude Code Session on a Maia-managed account from that account's folder, not the user's or another account's",
    () =>
      Effect.gen(function* () {
        const node = yield* accountNode;
        const thread = "4d5c1d1e-8f0a-4b8e-9a6e-1c2d3e4f5a6b";
        const work = yield* node.fixture.connect("claude-work", {
          executor: "claude-code",
        });
        const other = yield* node.fixture.connect("claude-other", {
          executor: "claude-code",
        });
        const { identity, sessionId } = yield* node.onAccount(work, thread);
        const { identity: otherIdentity } = yield* node.onAccount(other);
        if (
          identity?.account.kind !== "maia-managed" ||
          otherIdentity?.account.kind !== "maia-managed"
        )
          return yield* Effect.die(
            "Both Sessions run on Maia-managed accounts.",
          );
        const session = (prompt: string) => ({
          cwd: "/work/app",
          modifiedAt: new Date("2026-10-01T12:00:00.000Z"),
          prompt,
          sessionId: thread,
        });
        const own = join(node.root, "claude");
        const workFolder = identity.account.path;
        const otherFolder = otherIdentity.account.path;
        yield* Effect.promise(async () => {
          await writeClaudeSession(
            workFolder,
            session("From the work account."),
          );
          await writeClaudeSession(
            otherFolder,
            session("From another account."),
          );
          await writeClaudeSession(
            own,
            session("From the user's own account."),
          );
        });
        vi.stubEnv("CLAUDE_CONFIG_DIR", own);
        const read = yield* historyOf(node.services, sessionId).pipe(
          Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
        );

        expect(read[0]).toBe("From the work account.");
        expect(read).not.toContain("From the user's own account.");
        expect(read).not.toContain("From another account.");
      }).pipe(Effect.scoped),
  );

  it.effect.each(["codex-cli", "pi"] as const)(
    "refuses a %s Session on a gateway account before it reads anything",
    (executor) =>
      Effect.gen(function* () {
        const node = yield* accountNode;
        const created = yield* node.fixture.database.executeConnectionRequest(
          "actor_local_user",
          {
            method: "connection.gateway.create",
            parameters: {
              apiKey: "gw_history_key_0123456789",
              baseUrl: "https://gateway.example.com",
              commandId: "command_gateway_history",
              maxConcurrentSessions: 1,
              name: "gateway",
            },
          },
        );
        if (!("connection" in created))
          return yield* Effect.die("A gateway Connection was expected.");
        const gateway = created.connection.connectionId;
        yield* grantConnectionToProject(node.fixture.database, {
          actorId: "actor_local_user",
          connectionId: gateway,
          projectId: node.fixture.projectId,
        });
        const session = yield* node.fixture.create({
          connectionId: gateway,
          executor,
          model: "openai/gpt-5",
        });
        yield* node.fixture.start(session.session.id);
        yield* node.fixture.ready(session.session.id);

        expect(
          (yield* node.fixture.database.readSessionNativeIdentity(
            session.session.id,
          ))?.account,
        ).toEqual({ kind: "gateway" });
        expect(
          yield* Effect.flip(historyOf(node.services, session.session.id)),
        ).toMatchObject({
          code: "configuration_invalid",
          message:
            "History reads do not support a Session on a gateway account.",
        });
      }).pipe(Effect.scoped),
  );
});
