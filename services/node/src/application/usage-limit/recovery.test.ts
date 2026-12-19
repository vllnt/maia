import { it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { nodeAutomationActorId } from "../../node-automation/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import { sessionPrincipalFixture } from "../testing/session-principal.js";

import { startUsageLimitRecovery } from "./recovery.js";

const fixture = Effect.gen(function* () {
  const node = yield* sessionPrincipalFixture;
  const connectionId = yield* node.connection(4);
  const created = yield* node.operator({
    method: "session.create",
    parameters: {
      commandId: "command_create_limit",
      connectionId,
      expectedRevision: "0",
      workspaceId: node.workspaceId,
    },
  });
  if (created.method !== "session.create")
    return yield* Effect.die("Expected a Session.");
  const sessionId = created.session.id;
  const send = (commandId: string, text: string) =>
    Effect.gen(function* () {
      const { session } = yield* node.database.showSession(sessionId);
      yield* node.operator({
        method: "turn.send",
        parameters: {
          commandId,
          expectedRevision: session.revision,
          input: { text, type: "text" },
          sessionId,
        },
      });
    });
  const action = (choice: "at-reset" | "resume-now" | "snooze") =>
    Effect.gen(function* () {
      const { session } = yield* node.database.showSession(sessionId);
      return yield* node.operator({
        method: "session.usage-limit.set",
        parameters: {
          action: choice,
          commandId: `command_limit_${choice}`,
          expectedRevision: session.revision,
          sessionId,
        },
      });
    });
  yield* send("command_original", "Continue the work.");
  const read = node.database.showSession(sessionId);
  const take = (database = node.database) =>
    database
      .claimNextQueuedTurn(sessionId)
      .pipe(
        Effect.flatMap((turn) =>
          turn === undefined
            ? Effect.die("Expected a queued turn.")
            : Effect.succeed(turn),
        ),
      );
  const source = yield* take();
  const startWorker = (database = node.database) =>
    Effect.flatMap(node.turnsOn(database), (turns) =>
      startUsageLimitRecovery(database, turns),
    );
  return {
    ...node,
    action,
    connectionId,
    read,
    send,
    sessionId,
    source,
    startWorker,
    take,
  };
});

type Fixture = Effect.Success<typeof fixture>;

const future = (milliseconds: number) =>
  DateTime.now.pipe(
    Effect.map((now) =>
      new Date(DateTime.toEpochMillis(now) + milliseconds).toISOString(),
    ),
  );

const failLimited = (
  node: Fixture,
  resetAt?: string,
  {
    database = node.database,
    replayable = true,
    turnId = node.source.id,
  }: {
    readonly database?: NodeDatabaseResource;
    readonly replayable?: boolean;
    readonly turnId?: string;
  } = {},
) =>
  database.failTurn({
    reason: "runtime_failed",
    state: "failed",
    turnId,
    usageLimit: {
      replayable,
      ...(resetAt === undefined ? {} : { resetAt }),
    },
  });

const receipts = (node: Fixture, database = node.database) =>
  database
    .listReceipts({
      actor: nodeAutomationActorId("usage-limit", node.sessionId),
      limit: 20,
      method: "turn.send",
    })
    .pipe(Effect.map(({ items }) => items.map(({ commandId }) => commandId)));

/** Holds or lets go the Session's switch fence, as a switch in flight would. */
const fence = (node: Fixture, held: boolean) => {
  node.raw
    .prepare(
      held
        ? "UPDATE sessions SET switch_fence = 'command_switch' WHERE session_id = ?"
        : "UPDATE sessions SET switch_fence = NULL WHERE session_id = ?",
    )
    .run(node.sessionId);
};

const receiptOf = (node: Fixture, commandId: string) =>
  node.raw
    .prepare("SELECT 1 FROM command_receipts WHERE command_id = ?")
    .get(commandId);

describe("durable usage-limit recovery", () => {
  it.effect("preserves a due retry across Project archive and restore", () =>
    Effect.gen(function* () {
      const node = yield* fixture;
      const resetAt = yield* future(5000);
      yield* failLimited(node, resetAt);
      const archive = (archived: boolean) =>
        node.raw
          .prepare(
            "UPDATE projects SET archived_at = CASE WHEN ? THEN updated_at END WHERE project_id = ?",
          )
          .run(Number(archived), node.projectId);
      archive(true);
      yield* TestClock.adjust("5 seconds");
      expect(yield* node.database.dueUsageLimitTurns).toEqual([]);
      yield* node.database.deferUsageLimit({
        retry: false,
        sessionId: node.sessionId,
        turnId: node.source.id,
      });
      archive(false);
      expect(yield* node.database.dueUsageLimitTurns).toEqual([
        expect.objectContaining({ turnId: node.source.id }),
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "delivers one recovery turn at the recorded reset after reopening the Node database",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        const resetAt = yield* future(5000);
        yield* failLimited(node, resetAt);
        yield* node.send("command_later", "Later work.");
        expect((yield* node.read).session.usageLimit).toEqual({
          replayable: true,
          resetAt,
          snoozed: false,
          turnId: node.source.id,
        });
        expect(
          yield* node.database.claimNextQueuedTurn(node.sessionId),
        ).toBeUndefined();
        const restarted = yield* node.restart;
        yield* node.startWorker(restarted);
        yield* TestClock.adjust("4999 millis");
        expect(yield* receipts(node, restarted)).toEqual([]);
        yield* TestClock.adjust("1 millis");
        const retried = yield* node.take(restarted);
        expect(retried.input.text).toBe(node.source.input.text);
        expect(yield* receipts(node, restarted)).toEqual([
          `usage_retry.${node.source.id}`,
        ]);
        yield* TestClock.adjust("10 seconds");
        expect(
          (yield* restarted.showSession(node.sessionId)).session.usageLimit,
        ).toBeUndefined();
        expect(yield* restarted.dueUsageLimitTurns).toEqual([]);
        expect(yield* receipts(node, restarted)).toEqual([
          `usage_retry.${node.source.id}`,
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect("refuses to snooze a manual turn without a reset time", () =>
    Effect.gen(function* () {
      const node = yield* fixture;
      yield* failLimited(node, undefined, { replayable: false });
      const result = yield* Effect.result(node.action("snooze"));
      expect(result).toMatchObject({ failure: { code: "storage_conflict" } });
      expect((yield* node.read).session.usageLimit?.snoozed).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "releases snoozed manual recovery at reset without resending it",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        yield* failLimited(node, yield* future(5000), { replayable: false });
        yield* node.action("snooze");
        yield* node.startWorker();
        expect((yield* node.read).session.usageLimit?.snoozed).toBe(true);
        yield* TestClock.adjust("5 seconds");
        const { usageLimit } = (yield* node.read).session;
        const cleared = {
          replayable: false,
          snoozed: false,
          turnId: node.source.id,
        };
        expect(usageLimit).toEqual(cleared);
        const events = yield* node.operator({
          method: "session.events.list",
          parameters: {
            afterSessionCursor: "0",
            limit: 20,
            sessionId: node.sessionId,
          },
        });
        expect(events).toMatchObject({
          items: expect.arrayContaining([
            expect.objectContaining({
              eventType: "session.usage-limit.changed",
              payload: { usageLimit: cleared },
            }),
          ]),
        });
        expect(yield* receipts(node)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect("mutes attention when snoozed and still delivers at reset", () =>
    Effect.gen(function* () {
      const node = yield* fixture;
      const resetAt = yield* future(5000);
      yield* failLimited(node, resetAt);
      const result = yield* node.action("snooze");
      expect(result).toMatchObject({
        delivery: "new",
        session: { usageLimit: { snoozed: true } },
      });
      expect((yield* node.read).session.usageLimit?.snoozed).toBe(true);
      const events = yield* node.operator({
        method: "session.events.list",
        parameters: {
          afterSessionCursor: "0",
          limit: 20,
          sessionId: node.sessionId,
        },
      });
      expect(events).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            eventType: "session.usage-limit.changed",
            payload: { usageLimit: expect.objectContaining({ snoozed: true }) },
          }),
        ]),
      });
      const observed = yield* node.operator({
        method: "session.observe",
        parameters: { sessionIds: [node.sessionId] },
      });
      expect(
        observed.method === "session.observe" && observed.items[0]?.attention,
      ).toBeUndefined();
      yield* node.startWorker();
      yield* TestClock.adjust("5 seconds");
      expect((yield* node.take()).input.text).toBe(node.source.input.text);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "releases a snooze if a probe needs manual review and gives no reset time",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        yield* failLimited(node);
        yield* node.action("snooze");
        yield* node.startWorker();
        yield* TestClock.adjust("30 seconds");
        const probe = yield* node.take();
        yield* failLimited(node, undefined, {
          replayable: false,
          turnId: probe.id,
        });
        expect((yield* node.read).session.usageLimit).toEqual({
          replayable: false,
          snoozed: false,
          turnId: probe.id,
        });
        yield* TestClock.adjust("15 minutes");
        expect(yield* receipts(node)).toEqual([
          `usage_retry.${node.source.id}`,
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "honors an early resume and backs off if the provider refuses it again",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        yield* failLimited(node, yield* future(60_000));
        yield* node.startWorker();
        yield* node.action("resume-now");
        yield* TestClock.adjust("1 second");
        const first = yield* node.take();
        yield* failLimited(node, undefined, { turnId: first.id });
        yield* TestClock.adjust("59 seconds");
        expect(yield* receipts(node)).toEqual([
          `usage_retry.${node.source.id}`,
        ]);
        yield* TestClock.adjust("1 second");
        const second = yield* node.take();
        expect(second.input.text).toBe(first.input.text);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "probes early when the runtime ended and the refusal marked its account limited",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        const resetAt = yield* future(60_000);
        yield* failLimited(node, resetAt);
        yield* node.database.recordConnectionLimit({
          connectionId: node.connectionId,
          limitedUntil: resetAt,
        });
        yield* node.database.failSessionActivation({
          reason: "runtime_exited",
          sessionId: node.sessionId,
        });
        expect((yield* node.read).session.state).toBe("failed");
        yield* node.startWorker();
        yield* node.action("resume-now");
        yield* TestClock.adjust("1 second");
        expect(yield* receipts(node)).toEqual([
          `usage_retry.${node.source.id}`,
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "discards a pending retry when the person explicitly stops the Session",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        yield* failLimited(node, yield* future(5000));
        yield* node.startWorker();
        const { session } = yield* node.read;
        const stop = {
          method: "session.stop",
          parameters: {
            commandId: "command_explicit_stop",
            expectedRevision: session.revision,
            sessionId: node.sessionId,
          },
        } as const;
        const result = yield* node.operator(stop);
        const duplicate = yield* node.operator(stop);
        [result, duplicate].forEach((stopped) => {
          expect(
            stopped.method === "session.stop" && stopped.session.usageLimit,
          ).toBeUndefined();
        });
        yield* TestClock.adjust("5 seconds");
        expect((yield* node.read).session.usageLimit).toBeUndefined();
        expect(yield* receipts(node)).toEqual([]);
      }).pipe(Effect.scoped),
  );
  it.effect(
    "refuses a usage-limit change, retryably, while a switch holds the fence",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        yield* failLimited(node, yield* future(5000), { replayable: false });
        fence(node, true);
        const before = (yield* node.read).session.revision;
        const result = yield* Effect.result(node.action("snooze"));
        expect(result).toMatchObject({
          failure: { code: "storage_conflict", retryable: true },
        });
        const { session } = yield* node.read;
        expect(session.revision).toBe(before);
        expect(session.usageLimit?.snoozed).toBe(false);
        expect(receiptOf(node, "command_limit_snooze")).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.effect(
    "ends a snooze only once the switch holding the fence lets go",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        yield* failLimited(node, yield* future(5000), { replayable: false });
        yield* node.action("snooze");
        fence(node, true);
        const before = (yield* node.read).session.revision;
        yield* node.startWorker();
        yield* TestClock.adjust("6 seconds");
        const fenced = (yield* node.read).session;
        expect(fenced.revision).toBe(before);
        expect(fenced.usageLimit?.snoozed).toBe(true);
        fence(node, false);
        yield* TestClock.adjust("1 second");
        expect((yield* node.read).session.usageLimit?.snoozed).toBe(false);
      }).pipe(Effect.scoped),
  );
});
