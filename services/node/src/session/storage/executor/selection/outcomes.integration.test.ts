import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { protocolErrorSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { toProtocolError } from "../../../../runtime/errors/index.js";
import { sessionGrantFixture } from "../../../../testing/session-grants.js";
import { turnSendRequestDigest } from "../../../turn/storage/index.js";
import {
  actorId,
  autoCreate,
  createConnection,
  createSession,
  registerWorkspace,
  run,
  startSession,
  withDatabase,
} from "../testing/executor-fixture.js";

describe("vendor executor Session bindings", () => {
  it("names the first limit window when every account is limited", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const limited = await createConnection(database, { name: "codex-lim" });
      await run(
        database.recordConnectionLimit({
          connectionId: limited.connectionId,
          limitedUntil: "2099-01-01T00:00:00.000Z",
        }),
      );
      await expect(
        autoCreate(database, workspaceId, "command_auto_limited"),
      ).rejects.toMatchObject({
        code: "saturated",
        message: expect.stringContaining("2099-01-01T00:00:00.000Z"),
      });
    });
  });

  it("starts without a provider pool and enforces the account slot cap", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const first = await createSession(database, {
        commandId: "command_first",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      const second = await createSession(database, {
        commandId: "command_second",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      const started = await startSession(
        database,
        first.session.id,
        "command_start_first",
      );
      expect(started.session.state).toBe("starting");
      expect(started.session.executor).toEqual(first.session.executor);
      await expect(
        startSession(database, second.session.id, "command_start_second"),
      ).rejects.toMatchObject({ code: "saturated", retryable: true });
      const activation = await run(
        database.listSessionActivations("queued", 8),
      );
      expect(activation).toEqual([
        expect.objectContaining({
          executor: first.session.executor,
          runtime: "codex",
          sessionId: first.session.id,
        }),
      ]);
      expect(activation[0]?.provider).toBeUndefined();
    });
  });

  it("admits a refused Session once the account's cap is raised", async () => {
    await withDatabase(async (database) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const [first, second] = await Promise.all(
        ["command_cap_first", "command_cap_second"].map((commandId) =>
          createSession(database, {
            commandId,
            connectionId: connection.connectionId,
            workspaceId,
          }),
        ),
      );
      if (first === undefined || second === undefined)
        throw new Error("Sessions missing.");
      await startSession(database, first.session.id, "command_cap_start_1");
      await expect(
        startSession(database, second.session.id, "command_cap_start_2"),
      ).rejects.toMatchObject({ code: "saturated", retryable: true });
      const widened = await run(
        database.executeConnectionRequest(actorId, {
          method: "connection.capacity.set",
          parameters: {
            commandId: "command_cap_widen",
            connectionId: connection.connectionId,
            expectedRevision: connection.revision,
            maxConcurrentSessions: 2,
          },
        }),
      );
      expect(widened).toMatchObject({
        connection: { maxConcurrentSessions: 2, revision: "2" },
      });
      const started = await startSession(
        database,
        second.session.id,
        "command_cap_start_2_again",
      );
      expect(started.session.state).toBe("starting");
    });
  });

  it("refuses to start while the account is inside a vendor limit window", async () => {
    await withDatabase(async (database, paths) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const created = await createSession(database, {
        commandId: "command_limited",
        connectionId: connection.connectionId,
        workspaceId: workspaceId,
      });
      const raw = new DatabaseSync(paths.databasePath);
      try {
        raw
          .prepare(
            "UPDATE connections SET limited_until = '2999-01-01T00:00:00.000Z', revision = revision + 1",
          )
          .run();
      } finally {
        raw.close();
      }
      await expect(
        startSession(database, created.session.id, "command_start_limited"),
      ).rejects.toMatchObject({ code: "saturated" });
    });
  });

  it("refuses a turn while the Session's account is inside a vendor limit window", async () => {
    await withDatabase(async (database, paths) => {
      const workspaceId = await registerWorkspace(database);
      const connection = await createConnection(database);
      const created = await createSession(database, {
        commandId: "command_turn_limited",
        connectionId: connection.connectionId,
        workspaceId,
      });
      const sessionId = created.session.id;
      await startSession(database, sessionId, "command_start_turn_limited");
      await run(database.claimQueuedSessionActivation(sessionId));
      await run(
        database.completeSessionActivation({
          executableVersion: "0.153.4",
          runtimeSessionId: "thread_limited",
          runtimeThreadId: "thread_limited",
          sessionId,
        }),
      );
      const raw = new DatabaseSync(paths.databasePath);
      try {
        raw
          .prepare(
            "UPDATE connections SET limited_until = '2999-01-01T00:00:00.000Z', revision = revision + 1",
          )
          .run();
      } finally {
        raw.close();
      }
      const { session } = await run(database.showSession(sessionId));
      const parameters = {
        commandId: "command_turn_while_limited",
        expectedRevision: session.revision,
        input: { text: "summarize", type: "text" },
        sessionId,
      } as const;
      await expect(
        run(
          database.sendTurn({
            actorId,
            parameters,
            requestDigest: turnSendRequestDigest(parameters),
          }),
        ),
      ).rejects.toMatchObject({
        code: "saturated",
        message: expect.stringContaining("2999-01-01T00:00:00.000Z"),
      });
    });
  });
});

it.effect.each(["create", "start"] as const)(
  "refuses Session %s on a disabled account with a configuration fix, then recovers",
  (operation) =>
    Effect.gen(function* () {
      const fixture = yield* sessionGrantFixture;
      const connectionId = yield* fixture.connect("executor-work");
      const created = yield* fixture.create({ connectionId });
      const original = yield* fixture.database.showSession(created.session.id);
      const setState = (
        state: "disabled" | "enabled",
        expectedRevision: string,
      ) =>
        fixture.database.executeConnectionRequest(actorId, {
          method: "connection.state.set",
          parameters: {
            commandId: `command_${state}`,
            connectionId,
            expectedRevision,
            state,
          },
        });
      yield* setState("disabled", "1");
      const attempt =
        operation === "create"
          ? fixture.create({ connectionId }).pipe(Effect.asVoid)
          : fixture.start(created.session.id).pipe(Effect.asVoid);
      const refusal = yield* Effect.flip(attempt);
      expect(protocolErrorSchema.parse(toProtocolError(refusal))).toEqual({
        code: "configuration_invalid",
        message:
          "The executor connection is disabled. Enable the connection or choose another one.",
        retryable: false,
      });
      expect(
        (yield* fixture.database.showSession(created.session.id)).session,
      ).toEqual(original.session);
      expect(
        (yield* fixture.database.listSessions({ limit: 10 })).items,
      ).toHaveLength(1);
      expect(
        yield* fixture.database.listSessionActivations("queued", 10),
      ).toHaveLength(0);
      yield* setState("enabled", "2");
      yield* attempt;
      yield* attempt;
      expect(
        (yield* fixture.database.listSessions({ limit: 10 })).items,
      ).toHaveLength(operation === "create" ? 2 : 1);
      expect(
        yield* fixture.database.listSessionActivations("queued", 10),
      ).toHaveLength(operation === "start" ? 1 : 0);
    }).pipe(Effect.scoped),
);

it.effect("fails closed once an account's grant is revoked", () =>
  Effect.gen(function* () {
    const fixture = yield* sessionGrantFixture;
    const account = yield* fixture.connect("codex-work");
    const bound = yield* fixture.create({ connectionId: account });
    yield* fixture.grant(account, false);
    expect(
      yield* Effect.flip(fixture.create({ connectionId: account })),
    ).toMatchObject({
      code: "configuration_invalid",
      message: expect.stringContaining("maia connection grant set"),
    });
    expect(yield* Effect.flip(fixture.create())).toMatchObject({
      code: "resource_not_found",
      message: expect.stringContaining("maia connection grant set"),
    });
    expect(yield* Effect.flip(fixture.start(bound.session.id))).toMatchObject({
      code: "configuration_invalid",
    });
  }).pipe(Effect.scoped),
);

it.effect("refuses an ungranted account, then admits it once granted", () =>
  Effect.gen(function* () {
    const fixture = yield* sessionGrantFixture;
    const account = yield* fixture.connect("codex-work", { granted: false });
    expect(
      yield* Effect.flip(fixture.create({ connectionId: account })),
    ).toMatchObject({
      code: "configuration_invalid",
      message: expect.stringContaining(
        `maia connection grant set ${account} --project ${fixture.projectId}`,
      ),
    });
    yield* fixture.grant(account, true);
    const admitted = yield* fixture.create({ connectionId: account });
    expect(admitted.session.executor?.connectionId).toBe(account);
  }).pipe(Effect.scoped),
);
