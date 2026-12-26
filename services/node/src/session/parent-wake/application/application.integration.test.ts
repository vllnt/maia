import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { describe, expect } from "vitest";

import { makeObservationCommitSignal } from "../../../storage/journal/index.js";
import { migrationOneHundredTwentyEightSql } from "../../../storage/migrations/v120-v129/index.js";
import {
  migrationOneHundredFortyFourSql,
  migrationOneHundredFortyNineSql,
  migrationOneHundredFortyOneSql,
  migrationOneHundredFortySevenSql,
  migrationOneHundredFortySql,
} from "../../../storage/migrations/v140-v149/index.js";
import { migrationOneHundredFiftyThreeSql } from "../../../storage/migrations/v150-v159/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import {
  seedSessionTestWorkspace,
  seedTriggersTableSql,
} from "../../../testing/database.js";
import {
  addSessionBindingSequenceSql,
  addSessionExecutorSettingsSql,
  dropProjectArchivedAtSql,
  dropSessionBindingSequenceSql,
  dropSessionExecutorSettingsSql,
  dropSessionPinnedAtSql,
  dropSessionUsageLimitSql,
  dropTurnResumesSql,
  dropTurnUsageRecordSql,
} from "../../../testing/legacy-session.js";
import { makeReadySession } from "../../../testing/ready-session.js";
import { readSession } from "../../storage/index.js";
import { sendTurnRequest } from "../../turn/application/index.js";
import {
  checkTurnSend,
  sendTurn,
  turnSendRequestDigest,
} from "../../turn/storage/index.js";
import { CHILD_WAKE_BATCH } from "../storage/index.js";

import {
  parentWakeCommandId,
  type ParentWakeServices,
  startParentWakes,
} from "./index.js";
import {
  addChild,
  AT,
  makeFamily,
  makeLimitedParents,
  makeWaitingParents,
  read,
  sender,
  servicesFor,
  settleChildTurn,
  turnsOf,
  wakesOf,
} from "./testing/application.js";

describe("parent wake (SELF-3)", () => {
  it.effect(
    "delivers a running parent's wake within two passes behind more than a batch of wakes whose parents cannot take a turn",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const stuckParents = makeWaitingParents(
          database,
          "stuck",
          CHILD_WAKE_BATCH + 1,
        );
        const [archived, ...stopped] = stuckParents;
        stuckParents.forEach((stuck) =>
          database
            .prepare(
              "UPDATE sessions SET state = 'stopped' WHERE session_id = ?",
            )
            .run(stuck),
        );
        database
          .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
          .run(AT, archived ?? "");
        expect(stuckParents.length).toBeGreaterThan(CHILD_WAKE_BATCH);
        settleChildTurn(database, child, "completed");

        const pass = sender(database);
        yield* pass;
        yield* pass;

        expect(turnsOf(database, parent)).toHaveLength(1);
        expect(wakesOf(database, parent).map(({ outcome }) => outcome)).toEqual(
          ["delivered"],
        );
        expect(
          wakesOf(database, archived ?? "").map(({ outcome }) => outcome),
        ).toEqual(["refused"]);
        stopped.forEach((stuck) => {
          expect(turnsOf(database, stuck)).toEqual([]);
          expect(
            wakesOf(database, stuck).every(
              ({ outcome }) => outcome === "pending",
            ),
          ).toBe(true);
        });
        database.close();
      }),
  );

  it.effect(
    "delivers a ready parent's wake within two passes behind more than a batch of wakes the queue refuses to retry later",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const limited = makeLimitedParents(database);
        expect(limited.length).toBeGreaterThan(CHILD_WAKE_BATCH);
        const probed = limited[0] ?? "";
        const refusal = yield* Effect.flip(
          read(() => {
            checkTurnSend(
              database,
              {
                parameters: {
                  commandId: "command_probe_limited",
                  expectedRevision: readSession(database, probed).revision,
                  input: { text: "wake", type: "text" },
                  sessionId: probed,
                },
              },
              AT,
            );
          }),
        );
        expect(refusal).toMatchObject({ code: "saturated", retryable: true });
        settleChildTurn(database, child, "completed");

        const pass = sender(database);
        yield* pass;
        yield* pass;

        expect(turnsOf(database, parent)).toHaveLength(1);
        expect(wakesOf(database, parent).map(({ outcome }) => outcome)).toEqual(
          ["delivered"],
        );
        limited.forEach((sessionId) => {
          expect(turnsOf(database, sessionId)).toEqual([]);
          expect(
            wakesOf(database, sessionId).map(({ outcome }) => outcome),
          ).toEqual(["pending"]);
        });
        database.close();
      }),
  );

  it.effect(
    "spends no goal turn on a wake the turn queue refuses because the parent's runtime is not ready",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        database
          .prepare(
            `INSERT INTO session_goals(session_id, revision, text, digest,
              set_at, updated_at, budget_unit, budget_limit)
            VALUES (?, 1, 'Coordinate the children.', ?, ?, ?, 'turns', 3)`,
          )
          .run(parent, `sha256:${"0".repeat(64)}`, AT, AT);
        database
          .prepare(
            "UPDATE session_runtime_activations SET status = 'recovering' WHERE session_id = ?",
          )
          .run(parent);
        const childTurnId = settleChildTurn(database, child, "completed");
        const services = servicesFor(database);
        const send = sendTurnRequest(
          services,
          {
            method: "turn.send",
            parameters: {
              commandId: parentWakeCommandId(childTurnId),
              expectedRevision: readSession(database, parent).revision,
              input: { text: "wake", type: "text" },
              sessionId: parent,
            },
          },
          `actor_node-automation_parent-wake_${child}`,
        );

        const refusals = yield* Effect.forEach([1, 2, 3, 4], () =>
          Effect.flip(send),
        );

        expect(
          refusals.map(({ code, retryable }) => ({ code, retryable })),
        ).toEqual(
          refusals.map(() => ({ code: "storage_conflict", retryable: true })),
        );
        expect(
          database
            .prepare(
              "SELECT budget_used AS used, state FROM session_goals WHERE session_id = ?",
            )
            .get(parent),
        ).toEqual({ state: "active", used: 0 });
        database.close();
      }),
  );

  it.effect(
    "delivers a ready parent's wake behind more than a batch of refused-for-now wakes after one commit, then waits",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const signal = yield* makeObservationCommitSignal(database);
        const services = servicesFor(database);
        const listings = yield* Ref.make(0);
        const counted: ParentWakeServices = {
          ...services,
          database: {
            ...services.database,
            listPendingChildWakes: (afterRowId) =>
              Ref.update(listings, (count) => count + 1).pipe(
                Effect.andThen(
                  services.database.listPendingChildWakes(afterRowId),
                ),
              ),
          },
        };
        yield* Effect.forkScoped(startParentWakes(counted, signal));
        yield* Effect.yieldNow;
        expect(yield* Ref.get(listings)).toBe(1);

        // One synchronous burst: the signal wakes the sender once for it all.
        const limited = makeLimitedParents(database);
        settleChildTurn(database, child, "completed");

        const delivered = Effect.suspend(() =>
          turnsOf(database, parent).length === 1
            ? Effect.void
            : Effect.fail("not yet"),
        );
        yield* delivered.pipe(
          Effect.tapError(() => Effect.yieldNow),
          Effect.retry({ times: 200 }),
        );
        const settle = Effect.forEach(
          Array.from({ length: 200 }),
          () => Effect.yieldNow,
          { discard: true },
        );
        yield* settle;
        const afterDelivery = yield* Ref.get(listings);
        yield* settle;

        expect(yield* Ref.get(listings)).toBe(afterDelivery);
        // The start pass, two passes for the 18 wake batches, and at most two
        // for the commit the delivery itself made.
        expect(afterDelivery).toBeLessThanOrEqual(5);
        limited.forEach((sessionId) => {
          expect(turnsOf(database, sessionId)).toEqual([]);
        });
      }).pipe(Effect.scoped),
  );
});

/** The schema before event subscriptions (SUB-1): its wakes sit in `session_child_wakes`. */
const PRE_SUBSCRIPTION_VERSION = 125;

/**
 * A store at the schema before subscriptions, as a Node stopped on it left
 * it: an opted-in parent with two children; the wake of child A was in a
 * batch whose turn the send queued before the stop, and the wake of child B
 * was pending behind it. The test writes the rows as that schema's Node
 * wrote them.
 */
const makeStoppedPreSubscriptionStore = () => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, PRE_SUBSCRIPTION_VERSION, AT);
  // Today's Session code also reads later metadata; the upgrade drops it
  // again before its migrations add it.
  database.exec(migrationOneHundredTwentyEightSql);
  database.exec(addSessionExecutorSettingsSql);
  database.exec(migrationOneHundredFortySql);
  database.exec(migrationOneHundredFortyOneSql);
  database.exec(migrationOneHundredFortyFourSql);
  database.exec(migrationOneHundredFortySevenSql);
  database.exec(migrationOneHundredFortyNineSql);
  database.exec(seedTriggersTableSql);
  database.exec(migrationOneHundredFiftyThreeSql);
  database.exec(addSessionBindingSequenceSql);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  const parent = makeReadySession(database, "", { wakeOnChildSettle: true });
  const a = addChild(database, parent, "_upgrade_a");
  const b = addChild(database, parent, "_upgrade_b");
  const queue = (sessionId: string, commandId: string, text: string) => {
    const parameters = {
      commandId,
      expectedRevision: readSession(database, sessionId).revision,
      input: { text, type: "text" },
      sessionId,
    } as const;
    return sendTurn(
      database,
      {
        actorId: "actor_local_user",
        parameters,
        requestDigest: turnSendRequestDigest(parameters),
      },
      AT,
    ).turn.id;
  };
  const turnA = queue(a, "command_upgrade_a", "Work");
  const turnB = queue(b, "command_upgrade_b", "Work");
  const insert = database.prepare(
    `INSERT INTO session_child_wakes(wake_key, reason, child_turn_id,
      child_session_id, parent_session_id, turn_state, outcome, batch_key,
      created_at, updated_at)
      VALUES (?, 'turn', ?, ?, ?, 'completed', 'pending', NULLIF(?, ''), ?, ?)`,
  );
  insert.run(turnA, turnA, a, parent, turnA, AT, AT);
  insert.run(turnB, turnB, b, parent, "", AT, AT);
  const inFlight = queue(
    parent,
    parentWakeCommandId(turnA),
    "[Maia parent wake]",
  );
  return { database, inFlight, parent, turnA, turnB };
};

describe("parent wakes across the upgrade to subscriptions (SUB-1)", () => {
  it.effect(
    "delivers each wake a stopped Node left once: the in-flight batch keeps the turn it queued, the pending one gets one new turn",
    () =>
      Effect.gen(function* () {
        const { database, inFlight, parent, turnA, turnB } =
          makeStoppedPreSubscriptionStore();

        database.exec(dropSessionPinnedAtSql);
        database.exec(dropSessionExecutorSettingsSql);
        database.exec(dropTurnUsageRecordSql);
        database.exec(dropTurnResumesSql);
        database.exec(dropSessionUsageLimitSql);
        database.exec(`DROP TABLE session_background_marks;
          DROP TABLE triggers;
          DROP TABLE session_tool_selections;
          DROP TABLE mcp_server_previews;
          DROP TABLE mcp_servers;`);
        database.exec(dropProjectArchivedAtSql);
        database.exec(dropSessionBindingSequenceSql);
        applyMigrations(database, LATEST_SCHEMA_VERSION, AT);
        yield* sender(database);
        yield* sender(database);
        yield* sender(database);

        const turns = turnsOf(database, parent);
        expect(turns.map(({ commandId }) => commandId)).toEqual([
          parentWakeCommandId(turnA),
          parentWakeCommandId(turnB),
        ]);
        expect(turns[0]?.turnId).toBe(inFlight);
        expect(turns[1]?.text).toContain(`Turn: ${turnB}`);
        expect(turns[1]?.text).not.toContain(turnA);
        expect(wakesOf(database, parent)).toEqual([
          {
            outcome: "delivered",
            turnState: "completed",
            wakeTurnId: inFlight,
          },
          {
            outcome: "delivered",
            turnState: "completed",
            wakeTurnId: turns[1]?.turnId,
          },
        ]);
        database.close();
      }),
  );
});
