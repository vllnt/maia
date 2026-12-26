import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { TriggerCreateParameters } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { recordChildWake } from "../session/parent-wake/storage/index.js";
import {
  createSession,
  sessionCreateRequestDigest,
} from "../session/storage/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../testing/database/index.js";

import { executeTriggerRequest } from "./application.js";
import { makeTriggerDatabaseOperations } from "./database-operations.js";

const operator = "actor_local_user";
const MINUTE = 60_000;
const START = Date.parse(sessionTestRecordedAt);
const iso = (offset: number) => new Date(START + offset).toISOString();
const atStart = TestClock.setTime(START);

/** A top-level Session of `workspaceId` through the real create path. */
const createTopSession = (
  database: DatabaseSync,
  suffix: string,
  workspaceId = "workspace_01",
): string => {
  const parameters = {
    commandId: `command_trigger_session_${suffix}`,
    expectedRevision: "0" as const,
    workspaceId,
  };
  return createSession(
    database,
    {
      actorId: operator,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    sessionTestRecordedAt,
  ).session.id;
};

const indexes = (count: number) =>
  Array.from({ length: count }, (_, value) => value);

const operationsOf = (database: DatabaseSync) =>
  makeTriggerDatabaseOperations({
    database,
    semaphore: Semaphore.makeUnsafe(1),
  });

const create = (database: DatabaseSync, parameters: TriggerCreateParameters) =>
  operationsOf(database)
    .executeTriggerRequest(
      operator,
      { method: "trigger.create", parameters },
      "person",
    )
    .pipe(
      Effect.map((result) => {
        if (result.method !== "trigger.create")
          throw new TypeError(result.method);
        return result;
      }),
    );

const cancel = (
  database: DatabaseSync,
  commandId: string,
  triggerIds: string[],
) =>
  operationsOf(database).executeTriggerRequest(
    operator,
    {
      method: "trigger.cancel",
      parameters: { commandId, triggerIds },
    },
    "person",
  );

const show = (database: DatabaseSync, triggerId: string) =>
  operationsOf(database)
    .executeTriggerRequest(
      operator,
      {
        method: "trigger.show",
        parameters: { triggerId },
      },
      "person",
    )
    .pipe(
      Effect.map((result) => {
        if (result.method !== "trigger.show")
          throw new TypeError(result.method);
        return result;
      }),
    );

const statusOf = (database: DatabaseSync, sessionId: string): unknown =>
  database
    .prepare("SELECT status FROM sessions WHERE session_id = ?")
    .get(sessionId)?.status;

const eventsOf = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare(
      `SELECT event_type AS kind, payload_json AS payload FROM domain_events
      WHERE aggregate_type = 'session-trigger' AND aggregate_id = ?
      ORDER BY global_sequence`,
    )
    .all(sessionId)
    .map(({ kind, payload }) => ({
      kind,
      payload: JSON.parse(String(payload)),
    }));

/** A child-Session turn that settled, recorded the way the turn lifecycle records it. */
const settleTurn = (
  database: DatabaseSync,
  childSessionId: string,
  turnId: string,
) => {
  inImmediateTransaction(database, () => {
    recordChildWake(database, {
      childSessionId,
      childTurnId: turnId,
      reason: "turn",
      recordedAt: iso(1000),
      state: "completed",
    });
  });
};

describe("trigger operations", () => {
  let database: DatabaseSync;
  let owner: string;
  let target: string;
  beforeEach(() => {
    database = makeSessionTestDatabase();
    owner = createTopSession(database, "owner");
    target = createTopSession(database, "target");
  });
  afterEach(() => {
    database.close();
  });

  const onTarget = (
    commandId: string,
    extra: Partial<
      Extract<TriggerCreateParameters, { readonly source: "session" }>
    > = {},
  ) =>
    ({
      commandId,
      sessionId: owner,
      source: "session",
      target: { sessionId: target },
      topics: ["turn.settled"],
      ...extra,
    }) as const;

  it.effect("refuses to arm a new trigger while the Project is archived", () =>
    Effect.gen(function* () {
      yield* atStart;
      const existing = yield* create(
        database,
        onTarget("command_before_archive"),
      );
      database.exec(
        "UPDATE projects SET archived_at = updated_at WHERE project_id = 'project_01'",
      );
      const refused = yield* Effect.result(
        create(database, onTarget("command_archived_trigger")),
      );
      expect(refused).toMatchObject({
        failure: {
          code: "storage_conflict",
          message: expect.stringContaining("Project is archived"),
        },
      });
      const replay = yield* create(
        database,
        onTarget("command_before_archive"),
      );
      expect(replay.receipt.receiptId).toBe(existing.receipt.receiptId);
      database.exec(
        "UPDATE projects SET archived_at = NULL WHERE project_id = 'project_01'",
      );
      expect(
        (yield* create(database, onTarget("command_archived_trigger")))
          .delivery,
      ).toBe("new");
    }),
  );

  it.effect(
    "arms a trigger with a receipt and an event, lists it, and replays a retried create",
    () =>
      Effect.gen(function* () {
        yield* atStart;
        const created = yield* create(database, {
          ...onTarget("command_create_01"),
          note: "merge it",
        });
        expect(created).toMatchObject({
          delivery: "new",
          receipt: {
            method: "trigger.create",
            target: { id: owner, type: "session-trigger" },
          },
          trigger: {
            delivery: "queue",
            expiresAt: iso(24 * 60 * MINUTE),
            firesUsed: 0,
            maxFires: 1,
            note: "merge it",
            origin: "person",
            projectId: "project_01",
            sessionId: owner,
            source: "session",
            state: "armed",
            target: { sessionId: target },
            topics: ["turn.settled"],
          },
        });
        expect(created.trigger.triggerId).toMatch(/^trg_[a-f0-9]{32}$/u);
        expect(statusOf(database, owner)).toBe("waiting");
        expect(eventsOf(database, owner)).toEqual([
          {
            kind: "trigger.created",
            payload: {
              sessionId: owner,
              state: "armed",
              triggerIds: [created.trigger.triggerId],
            },
          },
        ]);

        const replayed = yield* create(database, {
          ...onTarget("command_create_01"),
          note: "merge it",
        });
        expect(replayed.delivery).toBe("duplicate");
        expect(replayed.trigger.triggerId).toBe(created.trigger.triggerId);

        const ops = operationsOf(database);
        const bySession = yield* ops.executeTriggerRequest(
          operator,
          {
            method: "trigger.list",
            parameters: { sessionId: owner },
          },
          "person",
        );
        const byProject = yield* ops.executeTriggerRequest(
          operator,
          {
            method: "trigger.list",
            parameters: { projectId: "project_01", state: "armed" },
          },
          "person",
        );
        const elsewhere = yield* ops.executeTriggerRequest(
          operator,
          {
            method: "trigger.list",
            parameters: { sessionId: target },
          },
          "person",
        );
        expect(bySession).toEqual({
          items: [created.trigger],
          method: "trigger.list",
        });
        expect(byProject).toEqual(bySession);
        expect(elsewhere).toEqual({ items: [], method: "trigger.list" });
      }),
  );

  it.effect(
    "cancels exact triggers, leaves one that already ended, and lifts waiting",
    () =>
      Effect.gen(function* () {
        yield* atStart;
        const first = yield* create(database, onTarget("command_create_01"));
        const second = yield* create(
          database,
          onTarget("command_create_02", { topics: ["question"] }),
        );
        const ids = [first.trigger.triggerId, second.trigger.triggerId];

        const cancelled = yield* cancel(database, "command_cancel_01", [
          ids[0] ?? "",
        ]);
        expect(cancelled).toMatchObject({
          delivery: "new",
          triggers: [{ state: "cancelled" }],
        });
        expect(statusOf(database, owner)).toBe("waiting");

        const both = yield* cancel(database, "command_cancel_02", ids);
        expect(both).toMatchObject({
          triggers: [{ state: "cancelled" }, { state: "cancelled" }],
        });
        expect(statusOf(database, owner)).not.toBe("waiting");
        expect(eventsOf(database, owner).map(({ kind }) => kind)).toEqual([
          "trigger.created",
          "trigger.created",
          "trigger.cancelled",
          "trigger.cancelled",
        ]);

        const other = yield* create(database, {
          ...onTarget("command_create_03"),
          sessionId: target,
          target: { sessionId: owner },
        });
        const mixed = yield* Effect.flip(
          cancel(database, "command_cancel_03", [
            ids[1] ?? "",
            other.trigger.triggerId,
          ]),
        );
        expect(mixed.code).toBe("trigger_target_refused");
        const unknown = yield* Effect.flip(
          cancel(database, "command_cancel_04", [`trg_${"0".repeat(32)}`]),
        );
        expect(unknown.code).toBe("resource_not_found");
      }),
  );

  it.effect(
    "fires a session trigger once when the watched Session's turn settles",
    () =>
      Effect.gen(function* () {
        yield* atStart;
        const finished = yield* create(database, onTarget("command_create_01"));
        const asked = yield* create(
          database,
          onTarget("command_create_02", { topics: ["question"] }),
        );

        settleTurn(database, target, "turn_target_01");
        settleTurn(database, target, "turn_target_01");

        const shown = yield* show(database, finished.trigger.triggerId);
        expect(shown.trigger).toMatchObject({ firesUsed: 1, state: "fired" });
        expect(shown.fires).toEqual([
          {
            eventKey: "turn_target_01",
            occurredAt: iso(1000),
            outcome: "pending",
            topic: "turn.settled",
          },
        ]);
        const untouched = yield* show(database, asked.trigger.triggerId);
        expect(untouched.trigger.state).toBe("armed");
        expect(untouched.fires).toEqual([]);
        expect(
          database
            .prepare(
              "SELECT json_extract(detail_json, '$.turnState') AS state FROM trigger_fires WHERE trigger_id = ?",
            )
            .get(finished.trigger.triggerId),
        ).toEqual({ state: "completed" });
        expect(eventsOf(database, owner).at(-1)).toEqual({
          kind: "trigger.fired",
          payload: {
            sessionId: owner,
            state: "fired",
            topic: "turn.settled",
            triggerIds: [finished.trigger.triggerId],
          },
        });
      }),
  );

  it.effect(
    "fires a session trigger when the watched Session asks a question",
    () =>
      Effect.gen(function* () {
        yield* atStart;
        const asked = yield* create(
          database,
          onTarget("command_create_01", { topics: ["question"] }),
        );
        inImmediateTransaction(database, () => {
          recordChildWake(database, {
            approvalId: "approval_question_01",
            childSessionId: target,
            reason: "question",
            recordedAt: iso(1000),
          });
        });
        const shown = yield* show(database, asked.trigger.triggerId);
        expect(shown.trigger.state).toBe("fired");
        expect(shown.fires.map(({ eventKey }) => eventKey)).toEqual([
          "approval_question_01",
        ]);
      }),
  );

  it.effect(
    "keeps a repeating session trigger armed for its fires, one per event",
    () =>
      Effect.gen(function* () {
        yield* atStart;
        const repeating = yield* create(
          database,
          onTarget("command_create_01", { maxFires: 2, repeat: true }),
        );
        settleTurn(database, target, "turn_target_01");
        settleTurn(database, target, "turn_target_01");
        expect(
          (yield* show(database, repeating.trigger.triggerId)).trigger,
        ).toMatchObject({
          firesUsed: 1,
          state: "armed",
        });
        settleTurn(database, target, "turn_target_02");
        settleTurn(database, target, "turn_target_03");
        const shown = yield* show(database, repeating.trigger.triggerId);
        expect(shown.trigger).toMatchObject({ firesUsed: 2, state: "fired" });
        expect(shown.fires.map(({ eventKey }) => eventKey)).toEqual([
          "turn_target_02",
          "turn_target_01",
        ]);
      }),
  );

  it.effect("fires a time trigger once at its instant on the test clock", () =>
    Effect.gen(function* () {
      yield* atStart;
      const at = iso(10 * MINUTE);
      const created = yield* create(database, {
        at,
        commandId: "command_create_01",
        sessionId: owner,
        source: "time",
      });
      expect(created.trigger).toMatchObject({
        nextDueAt: at,
        schedule: { at },
        topics: ["due"],
      });
      const ops = operationsOf(database);
      expect(yield* ops.runTriggerClock()).toEqual({ expired: 0, fired: 0 });

      yield* TestClock.adjust("10 minutes");
      expect(yield* ops.runTriggerClock()).toEqual({ expired: 0, fired: 1 });
      expect(yield* ops.runTriggerClock()).toEqual({ expired: 0, fired: 0 });
      const shown = yield* show(database, created.trigger.triggerId);
      expect(shown.trigger.state).toBe("fired");
      expect(shown.trigger.nextDueAt).toBeUndefined();
      expect(shown.fires).toEqual([
        {
          eventKey: `due:${at}`,
          occurredAt: at,
          outcome: "pending",
          topic: "due",
        },
      ]);
      expect(statusOf(database, owner)).not.toBe("waiting");
    }),
  );

  it.effect("expires an armed trigger past its expiry", () =>
    Effect.gen(function* () {
      yield* atStart;
      const created = yield* create(
        database,
        onTarget("command_create_01", { expiresInMinutes: 1 }),
      );
      const ops = operationsOf(database);
      yield* TestClock.adjust("59 seconds");
      expect(yield* ops.runTriggerClock()).toEqual({ expired: 0, fired: 0 });
      yield* TestClock.adjust("1 second");
      expect(yield* ops.runTriggerClock()).toEqual({ expired: 1, fired: 0 });
      expect(
        (yield* show(database, created.trigger.triggerId)).trigger.state,
      ).toBe("expired");
      expect(eventsOf(database, owner).at(-1)?.kind).toBe("trigger.expired");
      expect(statusOf(database, owner)).not.toBe("waiting");

      settleTurn(database, target, "turn_target_late");
      expect((yield* show(database, created.trigger.triggerId)).fires).toEqual(
        [],
      );
    }),
  );

  it.effect("refuses a time instant after the trigger's expiry", () =>
    Effect.gen(function* () {
      yield* atStart;
      const late = yield* Effect.flip(
        create(database, {
          at: iso(30 * MINUTE),
          commandId: "command_create_01",
          expiresInMinutes: 20,
          sessionId: owner,
          source: "time",
        }),
      );
      expect(late.code).toBe("frame_invalid");
      const beyond = yield* Effect.flip(
        create(database, {
          at: iso(8 * 24 * 60 * MINUTE),
          commandId: "command_create_02",
          sessionId: owner,
          source: "time",
        }),
      );
      expect(beyond.code).toBe("frame_invalid");
    }),
  );

  it.effect("holds the per-Session, time and per-Project caps", () =>
    Effect.gen(function* () {
      yield* atStart;
      yield* Effect.forEach(indexes(4), (index) =>
        create(database, {
          commandId: `command_time_${String(index)}`,
          everyMinutes: 30,
          sessionId: owner,
          source: "time",
        }),
      );
      const fifthTime = yield* Effect.flip(
        create(database, {
          commandId: "command_time_4",
          everyMinutes: 30,
          sessionId: owner,
          source: "time",
        }),
      );
      expect(fifthTime.code).toBe("trigger_limit_reached");

      yield* Effect.forEach(indexes(12), (index) =>
        create(database, onTarget(`command_session_${String(index)}`)),
      );
      const seventeenth = yield* Effect.flip(
        create(database, onTarget("command_session_12")),
      );
      expect(seventeenth.code).toBe("trigger_limit_reached");

      const others = ["a", "b", "c"].map((suffix) =>
        createTopSession(database, `cap_${suffix}`),
      );
      yield* Effect.forEach(others, (sessionId) =>
        Effect.forEach(indexes(16), (index) =>
          create(database, {
            ...onTarget(`command_${sessionId}_${String(index)}`),
            sessionId,
          }),
        ),
      );
      const fourth = createTopSession(database, "cap_d");
      const overProject = yield* Effect.flip(
        create(database, {
          ...onTarget("command_project_cap"),
          sessionId: fourth,
        }),
      );
      expect(overProject.code).toBe("trigger_limit_reached");
    }),
  );

  it.effect(
    "refuses a target it may not watch, an unknown one alike, and an owner the Node does not hold",
    () =>
      Effect.gen(function* () {
        yield* atStart;
        const own = yield* Effect.flip(
          create(
            database,
            onTarget("command_create_01", { target: { sessionId: owner } }),
          ),
        );
        expect(own.code).toBe("trigger_target_refused");
        const missing = yield* Effect.flip(
          create(
            database,
            onTarget("command_create_02", {
              target: { sessionId: "session_missing" },
            }),
          ),
        );
        expect(missing.code).toBe("trigger_target_refused");
        const noOwner = yield* Effect.flip(
          create(database, {
            ...onTarget("command_create_03"),
            sessionId: "session_missing",
          }),
        );
        expect(noOwner.code).toBe("resource_not_found");

        seedSessionTestWorkspace(database, {
          projectId: "project_02",
          revision: 2n,
          workspaceId: "workspace_02",
        });
        const foreign = createTopSession(database, "foreign", "workspace_02");
        const crossProject = yield* Effect.flip(
          create(
            database,
            onTarget("command_create_04", { target: { sessionId: foreign } }),
          ),
        );
        expect(crossProject.code).toBe("trigger_target_refused");

        database
          .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
          .run(sessionTestRecordedAt, target);
        const archived = yield* Effect.flip(
          create(database, onTarget("command_create_05")),
        );
        expect(archived.code).toBe("trigger_target_refused");
      }),
  );

  it.effect(
    "refuses a Session's own credential: until Session tools land, a person alone uses triggers",
    () =>
      Effect.gen(function* () {
        yield* atStart;
        const refused = yield* Effect.flip(
          executeTriggerRequest(
            { database: operationsOf(database), profile: "default" },
            { method: "trigger.list", parameters: {} },
            new Uint8Array([1, 2, 3]),
          ),
        );
        expect(refused.code).toBe("authentication_failed");
      }),
  );
});
