import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { seedSessionTestWorkspace } from "../../testing/database/index.js";
import { makePreviewProofs } from "../preview-proof/index.js";

import {
  executeSpawnCapsRequest,
  makeSpawnCapsDatabaseOperations,
} from "./operations.js";

const actorId = "actor_local_user";
const startedAt = Date.parse("2026-11-25T10:00:00.000Z");
const raised = { concurrency: 8, depth: 5, fanOut: 16 } as const;

const setup = Effect.gen(function* () {
  yield* TestClock.setTime(startedAt);
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, "2026-11-25T10:00:00.000Z");
  const operations = makeSpawnCapsDatabaseOperations({
    database,
    previewProofs: makePreviewProofs(),
    semaphore: yield* Semaphore.make(1),
  });
  return { database, operations };
});

type Setup = Effect.Success<typeof setup>;

const show = ({ operations }: Setup, sessionId?: string) =>
  Effect.flatMap(
    operations.executeSpawnCapsRequest(actorId, {
      method: "session.spawn-caps.show",
      parameters: sessionId === undefined ? {} : { sessionId },
    }),
    (result) =>
      result.method === "session.spawn-caps.show"
        ? Effect.succeed(result)
        : Effect.die("A show was expected."),
  );

const preview = (
  { operations }: Setup,
  fields: { commandId?: string; expectedRevision?: string } = {},
) =>
  Effect.flatMap(
    operations.executeSpawnCapsRequest(actorId, {
      method: "session.spawn-caps.preview",
      parameters: {
        caps: raised,
        commandId: fields.commandId ?? "command_caps",
        expectedRevision: fields.expectedRevision ?? "0",
      },
    }),
    (result) =>
      result.method === "session.spawn-caps.preview"
        ? Effect.succeed(result)
        : Effect.die("A preview was expected."),
  );

type Preview = Effect.Success<ReturnType<typeof preview>>;

const confirmationOf = ({
  current: _current,
  method: _method,
  ...minted
}: Preview) => minted;

const confirm = (
  { operations }: Setup,
  parameters: ReturnType<typeof confirmationOf>,
) =>
  operations.executeSpawnCapsRequest(actorId, {
    method: "session.spawn-caps.confirm",
    parameters,
  });

const count = (database: DatabaseSync, table: string) =>
  database.prepare(`SELECT count(*) AS n FROM ${table}`).get();

describe("spawn caps show", () => {
  it.effect("shows the default caps and a parent's standing on this Node", () =>
    Effect.gen(function* () {
      const context = yield* setup;
      expect(yield* show(context)).toEqual({
        caps: {
          caps: { concurrency: 4, depth: 3, fanOut: 8 },
          revision: "0",
          source: "default",
        },
        method: "session.spawn-caps.show",
      });
      seedSessionTestWorkspace(context.database, {
        projectId: "project_01",
        revision: 1n,
        workspaceId: "workspace_01",
      });
      context.database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
             profile, state, revision, created_at, updated_at)
           VALUES ('session_parent', 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
        )
        .run("2026-11-25T10:00:00.000Z", "2026-11-25T10:00:00.000Z");
      // A Session with no lineage row reads as a worker (D-346 reports the role).
      expect((yield* show(context, "session_parent")).standing).toEqual({
        children: { live: 0, total: 0 },
        depth: 0,
        role: "worker",
        sessionId: "session_parent",
      });
      context.database
        .prepare(
          "INSERT INTO session_lineage(session_id, role, depth) VALUES ('session_parent', 'orchestrator', 1)",
        )
        .run();
      expect((yield* show(context, "session_parent")).standing?.role).toBe(
        "orchestrator",
      );
      expect((yield* show(context, "session_elsewhere")).standing).toEqual({
        children: { live: 0, total: 0 },
        sessionId: "session_elsewhere",
      });
    }),
  );
});

describe("spawn caps change", () => {
  it.effect(
    "previews the new caps beside the current ones and persists nothing",
    () =>
      Effect.gen(function* () {
        const context = yield* setup;
        const minted = yield* preview(context);
        expect(minted).toMatchObject({
          caps: raised,
          commandId: "command_caps",
          current: { revision: "0", source: "default" },
          expectedRevision: "0",
          validUntil: "2026-11-25T10:00:30.000Z",
        });
        expect(minted.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
        expect(count(context.database, "session_spawn_caps")).toEqual({ n: 0 });
        expect(count(context.database, "command_receipts")).toEqual({ n: 0 });
      }),
  );

  it.effect(
    "confirms a raise under a receipt and an event, and replays it after the preview expires",
    () =>
      Effect.gen(function* () {
        const context = yield* setup;
        const parameters = confirmationOf(yield* preview(context));
        const first = yield* confirm(context, parameters);
        expect(first).toMatchObject({
          caps: { caps: raised, revision: "1", source: "node" },
          delivery: "new",
          method: "session.spawn-caps.confirm",
          receipt: {
            actorId,
            method: "session.spawn-caps.confirm",
            target: { id: "node", type: "session-spawn-caps" },
          },
        });
        expect(
          context.database
            .prepare(
              "SELECT event_type AS type, payload_json AS payload FROM domain_events WHERE aggregate_type = 'session-spawn-caps'",
            )
            .all(),
        ).toEqual([
          {
            payload: JSON.stringify({
              caps: raised,
              previous: { concurrency: 4, depth: 3, fanOut: 8 },
            }),
            type: "session.spawn-caps.changed",
          },
        ]);
        expect((yield* show(context)).caps).toMatchObject({
          caps: raised,
          revision: "1",
        });

        yield* TestClock.adjust("31 seconds");
        const retried = yield* confirm(context, parameters);
        expect(retried).toMatchObject({ delivery: "duplicate" });
        if (
          retried.method !== "session.spawn-caps.confirm" ||
          first.method !== "session.spawn-caps.confirm"
        )
          return yield* Effect.die("Confirm results were expected.");
        expect(retried.receipt.receiptId).toBe(first.receipt.receiptId);
        expect(count(context.database, "command_receipts")).toEqual({ n: 1 });
      }),
  );

  it.effect("never raises a cap without the preview this Node minted", () =>
    Effect.gen(function* () {
      const context = yield* setup;
      const minted = confirmationOf(yield* preview(context));
      const forged = [
        { ...minted, proof: "A".repeat(43) },
        { ...minted, inputDigest: "0".repeat(64) },
        { ...minted, caps: { ...raised, depth: 8 } },
        { ...minted, validUntil: "2026-11-25T11:00:00.000Z" },
      ];
      const refused = yield* Effect.forEach(forged, (parameters) =>
        Effect.flip(confirm(context, parameters)),
      );
      expect(refused.map(({ code }) => code)).toEqual(
        forged.map(() => "storage_conflict"),
      );
      yield* TestClock.adjust("31 seconds");
      expect((yield* Effect.flip(confirm(context, minted))).code).toBe(
        "storage_conflict",
      );
      expect((yield* show(context)).caps.revision).toBe("0");
    }),
  );

  it.effect(
    "refuses a stale revision at preview and at confirm, naming the current one",
    () =>
      Effect.gen(function* () {
        const context = yield* setup;
        const stale = confirmationOf(
          yield* preview(context, { commandId: "command_stale" }),
        );
        yield* confirm(context, confirmationOf(yield* preview(context)));

        const atConfirm = yield* Effect.flip(confirm(context, stale));
        const atPreview = yield* Effect.flip(
          preview(context, { commandId: "command_other" }),
        );

        [atConfirm, atPreview].forEach((refused) => {
          expect(refused).toMatchObject({
            code: "storage_conflict",
            message:
              "The spawn caps stand at revision 1, not the expected revision 0.",
            retryable: true,
          });
        });
      }),
  );

  it.effect(
    "refuses a change, but not a read, from a request carrying an Invocation attachment",
    () =>
      Effect.gen(function* () {
        const context = yield* setup;
        const credential = new Uint8Array([1]);
        const refused = yield* Effect.flip(
          executeSpawnCapsRequest(
            context.operations,
            {
              method: "session.spawn-caps.preview",
              parameters: {
                caps: raised,
                commandId: "command_agent",
                expectedRevision: "0",
              },
            },
            credential,
          ),
        );
        expect(refused.code).toBe("authentication_failed");
        const read = yield* executeSpawnCapsRequest(
          context.operations,
          { method: "session.spawn-caps.show", parameters: {} },
          credential,
        );
        expect(read.method).toBe("session.spawn-caps.show");
      }),
  );
});
