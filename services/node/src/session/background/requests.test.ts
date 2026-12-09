import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { BackgroundJob } from "../../harness/conversation/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { insertSession } from "../../testing/port-lease-database.js";
import { makePreviewProofs } from "../preview-proof/index.js";

import { makeSessionBackgroundDatabaseOperations } from "./operations.js";
import {
  type BackgroundRuntime,
  executeSessionBackgroundRequest,
  type SessionBackgroundRequest,
} from "./requests.js";

const startedAt = Date.parse("2026-12-07T23:00:00.000Z");
const actorId = "actor_local_user";
const sessionId = "session_bg";

const job = (fields: Partial<BackgroundJob> = {}): BackgroundJob => ({
  held: true,
  id: "task_01",
  kind: "shell",
  label: "sleep 60",
  nativeId: "task_01",
  startedAt,
  state: "running",
  ...fields,
});

/** A Node database with one Session, and a runtime that hosts it with `jobs` and records each stop and wake. */
const setup = (input: {
  readonly jobs?: readonly BackgroundJob[];
  readonly live?: boolean;
  readonly stoppable?: boolean;
}) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(startedAt);
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    applyMigrations(
      database,
      LATEST_SCHEMA_VERSION,
      "2026-12-07T23:00:00.000Z",
    );
    insertSession(database, sessionId);
    const stops: string[] = [];
    const wakes: string[] = [];
    const jobs = [...(input.jobs ?? [job()])];
    const runtime: BackgroundRuntime = {
      listBackgroundJobs: () =>
        Effect.succeed(
          input.live === false
            ? undefined
            : { jobs, stoppable: input.stoppable ?? true },
        ),
      ...(input.stoppable === false
        ? {}
        : {
            stopBackgroundJob: ({ jobId }) =>
              Effect.sync(() => {
                stops.push(jobId);
              }),
          }),
      wakeSession: (id) =>
        Effect.sync(() => {
          wakes.push(id);
        }),
    };
    const services = {
      database: makeSessionBackgroundDatabaseOperations({
        database,
        previewProofs: makePreviewProofs(),
        semaphore: yield* Semaphore.make(1),
      }),
      runtimeOf: (id: string) =>
        Effect.succeed(id === sessionId ? runtime : undefined),
    };
    const run = (request: SessionBackgroundRequest, actor = actorId) =>
      executeSessionBackgroundRequest(services, actor, request);
    return { database, run, stops, wakes };
  });

const failureCode = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ code }) => code),
  );

const marks = (database: DatabaseSync) =>
  database
    .prepare("SELECT job_id AS jobId FROM session_background_marks")
    .all();

const command = { commandId: "command_bg", jobId: "task_01", sessionId };

describe("Session background jobs", () => {
  it.effect(
    "lists the live jobs with their marks, and none when no harness of the Session runs here",
    () =>
      Effect.gen(function* () {
        const { run } = yield* setup({
          jobs: [
            job(),
            job({ endedAt: startedAt + 5000, id: "task_02", state: "failed" }),
          ],
        });
        yield* run({
          method: "session.background.mark",
          parameters: command,
        });
        const listed = yield* run({
          method: "session.background.list",
          parameters: { sessionId },
        });
        expect(listed).toEqual({
          jobs: [
            {
              id: "task_01",
              kind: "shell",
              label: "sleep 60",
              marked: true,
              startedAt: "2026-12-07T23:00:00.000Z",
              state: "running",
              stoppable: true,
            },
            {
              endedAt: "2026-12-07T23:00:05.000Z",
              id: "task_02",
              kind: "shell",
              label: "sleep 60",
              marked: false,
              startedAt: "2026-12-07T23:00:00.000Z",
              state: "failed",
              stoppable: false,
            },
          ],
          method: "session.background.list",
          observed: true,
          observedAt: "2026-12-07T23:00:00.000Z",
          sessionId,
        });
        const offline = yield* setup({ live: false });
        expect(
          yield* offline.run({
            method: "session.background.list",
            parameters: { sessionId },
          }),
        ).toMatchObject({ jobs: [], observed: false });
        expect(
          yield* failureCode(
            offline.run({
              method: "session.background.list",
              parameters: { sessionId: "session_missing" },
            }),
          ),
        ).toBe("resource_not_found");
      }),
  );

  it.effect(
    "marks a running job once under a receipt, wakes the turn worker, and refuses a job that does not run",
    () =>
      Effect.gen(function* () {
        const { database, run, wakes } = yield* setup({});
        const first = yield* run({
          method: "session.background.mark",
          parameters: command,
        });
        expect(first).toMatchObject({
          delivery: "new",
          method: "session.background.mark",
          receipt: {
            method: "session.background.mark",
            target: { id: sessionId, type: "session-background" },
          },
        });
        const again = yield* run({
          method: "session.background.mark",
          parameters: command,
        });
        if (first.method !== "session.background.mark")
          return yield* Effect.die("A mark was expected.");
        expect(again).toMatchObject({
          delivery: "duplicate",
          receipt: { receiptId: first.receipt.receiptId },
        });
        expect(marks(database)).toEqual([{ jobId: "task_01" }]);
        expect(wakes).toEqual([sessionId, sessionId]);
        expect(
          yield* failureCode(
            run({
              method: "session.background.mark",
              parameters: {
                ...command,
                commandId: "command_other",
                jobId: "task_09",
              },
            }),
          ),
        ).toBe("resource_not_found");
        const ended = yield* setup({
          jobs: [job({ endedAt: startedAt, state: "completed" })],
        });
        expect(
          yield* failureCode(
            ended.run({
              method: "session.background.mark",
              parameters: command,
            }),
          ),
        ).toBe("resource_not_found");
      }),
  );

  it.effect(
    "stops exactly the previewed job once, and records the stop under a receipt",
    () =>
      Effect.gen(function* () {
        const { run, stops } = yield* setup({});
        const preview = yield* run({
          method: "session.background.cancel.preview",
          parameters: command,
        });
        if (preview.method !== "session.background.cancel.preview")
          return yield* Effect.die("A preview was expected.");
        expect(preview.job).toMatchObject({ id: "task_01", stoppable: true });
        expect(stops).toEqual([]);
        const confirmation = {
          ...command,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          validUntil: preview.validUntil,
        };
        const confirmed = yield* run({
          method: "session.background.cancel.confirm",
          parameters: confirmation,
        });
        expect(confirmed).toMatchObject({
          delivery: "new",
          jobId: "task_01",
          receipt: {
            method: "session.background.cancel.confirm",
            target: { id: sessionId, type: "session-background" },
          },
        });
        const replay = yield* run({
          method: "session.background.cancel.confirm",
          parameters: confirmation,
        });
        expect(replay).toMatchObject({ delivery: "duplicate" });
        expect(stops).toEqual(["task_01"]);
      }),
  );

  it.effect(
    "refuses a stop another actor previewed, an expired preview, and a stop the harness does not offer",
    () =>
      Effect.gen(function* () {
        const { run, stops } = yield* setup({});
        const preview = yield* run({
          method: "session.background.cancel.preview",
          parameters: command,
        });
        if (preview.method !== "session.background.cancel.preview")
          return yield* Effect.die("A preview was expected.");
        const confirm = (actor: string) =>
          run(
            {
              method: "session.background.cancel.confirm",
              parameters: {
                ...command,
                inputDigest: preview.inputDigest,
                proof: preview.proof,
                validUntil: preview.validUntil,
              },
            },
            actor,
          );
        expect(yield* failureCode(confirm("actor_session_other"))).toBe(
          "storage_conflict",
        );
        yield* TestClock.adjust("31 seconds");
        expect(yield* failureCode(confirm(actorId))).toBe("storage_conflict");
        expect(stops).toEqual([]);
        const refusing = yield* setup({ stoppable: false });
        expect(
          yield* failureCode(
            refusing.run({
              method: "session.background.cancel.preview",
              parameters: command,
            }),
          ),
        ).toBe("command_not_implemented");
      }),
  );

  it.effect("writes no receipt when the harness fails to stop the job", () =>
    Effect.gen(function* () {
      const { database, run } = yield* setup({});
      const preview = yield* run({
        method: "session.background.cancel.preview",
        parameters: command,
      });
      if (preview.method !== "session.background.cancel.preview")
        return yield* Effect.die("A preview was expected.");
      const failing = {
        database: makeSessionBackgroundDatabaseOperations({
          database,
          previewProofs: makePreviewProofs(),
          semaphore: yield* Semaphore.make(1),
        }),
        runtimeOf: () =>
          Effect.succeed<BackgroundRuntime>({
            listBackgroundJobs: () =>
              Effect.succeed({ jobs: [job()], stoppable: true }),
            stopBackgroundJob: () =>
              Effect.fail(
                makeNodeRuntimeError("outcome_unknown", "No acknowledgement."),
              ),
            wakeSession: () => Effect.void,
          }),
      };
      expect(
        yield* failureCode(
          executeSessionBackgroundRequest(failing, actorId, {
            method: "session.background.cancel.preview",
            parameters: command,
          }).pipe(
            Effect.flatMap((fresh) =>
              fresh.method === "session.background.cancel.preview"
                ? executeSessionBackgroundRequest(failing, actorId, {
                    method: "session.background.cancel.confirm",
                    parameters: {
                      ...command,
                      inputDigest: fresh.inputDigest,
                      proof: fresh.proof,
                      validUntil: fresh.validUntil,
                    },
                  })
                : Effect.die("A preview was expected."),
            ),
          ),
        ),
      ).toBe("outcome_unknown");
      expect(
        database
          .prepare(
            "SELECT COUNT(*) AS count FROM command_receipts WHERE method = ?",
          )
          .get("session.background.cancel.confirm"),
      ).toEqual({ count: 0 });
    }),
  );

  it.effect(
    "drops every mark at the Node's start, when no harness runs yet",
    () =>
      Effect.gen(function* () {
        const { database, run } = yield* setup({});
        yield* run({ method: "session.background.mark", parameters: command });
        expect(marks(database)).toHaveLength(1);
        const operations = makeSessionBackgroundDatabaseOperations({
          database,
          previewProofs: makePreviewProofs(),
          semaphore: yield* Semaphore.make(1),
        });
        yield* operations.clearBackgroundMarksAtStart;
        expect(marks(database)).toEqual([]);
      }),
  );
});
