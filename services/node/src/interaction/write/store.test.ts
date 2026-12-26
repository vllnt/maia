import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  answerRequest,
  cancelRequest,
  createRequest,
  databaseSnapshot,
  interactionFixture,
  listRequest,
  showRequest,
} from "../../testing/storage/index.js";

it.effect(
  "records exact literal content without changing the Session or allocating an activation",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      const before = yield* databaseSnapshot(fixture.database);
      const created = yield* fixture.run(createRequest("command_create"));
      expect(created).toMatchObject({
        actorId: "actor_local_user",
        delivery: "new",
        interaction: {
          activationId: JSON.parse("null"),
          body: "Record <b>literal</b> preference\nNo command is authorized.",
          lifecycleStatus: "pending",
          requestingActorId: "actor_local_user",
          revision: "1",
          wakeDisposition: "record-only",
        },
        method: "interaction.create",
        receipt: {
          aggregateRevision: "1",
          target: { id: "interaction_1", type: "interaction" },
        },
      });
      const after = yield* databaseSnapshot(fixture.database);
      expect(after.sessions).toEqual(before.sessions);
      expect(after.receipts).toHaveLength(1);
      expect(after.events).toHaveLength(1);
      expect(
        yield* Effect.sync(() =>
          fixture.database
            .prepare("SELECT * FROM session_runtime_activations")
            .all(),
        ),
      ).toEqual([]);
      expect(yield* fixture.run(showRequest())).toMatchObject({
        interaction: { lifecycleStatus: "pending" },
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "denies wrong scope, missing targets, non-idle and stale Sessions before any write",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      const before = yield* databaseSnapshot(fixture.database);
      yield* Effect.forEach(
        [
          { projectId: "project_02" },
          { sessionId: "session_missing" },
          { expectedSessionRevision: "2" },
        ],
        (overrides) =>
          Effect.flip(fixture.run(createRequest("command_bad", overrides))),
      );
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
      yield* Effect.sync(() => {
        fixture.database.exec(
          "UPDATE sessions SET state = 'running' WHERE session_id = 'session_01'",
        );
      });
      const running = yield* databaseSnapshot(fixture.database);
      expect(
        (yield* Effect.flip(fixture.run(createRequest("command_running"))))
          .code,
      ).toBe("storage_conflict");
      expect(yield* databaseSnapshot(fixture.database)).toEqual(running);
    }).pipe(Effect.scoped),
);

it.effect(
  "replays the original create and answer after expiry and later Session activity",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      const request = createRequest("command_create", {
        expiresAt: "1970-01-01T00:00:02.000Z",
      });
      const created = yield* fixture.run(request);
      yield* Effect.sync(() => {
        fixture.database.exec(
          "UPDATE sessions SET state = 'running', revision = 2 WHERE session_id = 'session_01'",
        );
      });
      const answered = yield* fixture.run(answerRequest());
      yield* TestClock.adjust("3 seconds");
      const before = yield* databaseSnapshot(fixture.database);
      expect(yield* fixture.run(request)).toEqual({
        ...created,
        delivery: "duplicate",
      });
      expect(yield* fixture.run(answerRequest())).toEqual({
        ...answered,
        delivery: "duplicate",
      });
      expect(yield* fixture.run(showRequest())).toMatchObject({
        interaction: { lifecycleStatus: "answered", revision: "2" },
      });
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
      expect(
        (yield* Effect.flip(
          fixture.run(createRequest("command_create", { subject: "Changed" })),
        )).code,
      ).toBe("storage_conflict");
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps answers out of list, receipts and events and denies another actor's detail or mutation",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* fixture.run(createRequest("command_create"));
      yield* fixture.run(answerRequest());
      const listed = yield* fixture.run(listRequest());
      expect(JSON.stringify(listed)).not.toContain("Synthetic private answer");
      const snapshot = yield* databaseSnapshot(fixture.database);
      expect(JSON.stringify(snapshot.receipts)).not.toContain(
        "Synthetic private answer",
      );
      expect(JSON.stringify(snapshot.events)).not.toContain(
        "Synthetic private answer",
      );
      expect(yield* fixture.run(showRequest())).toMatchObject({
        interaction: {
          answer: {
            kind: "text",
            value: "Synthetic private answer\nYes is not approval.",
          },
        },
      });
      expect(
        (yield* Effect.flip(fixture.run(showRequest(), "actor_other"))).code,
      ).toBe("resource_not_found");
      yield* Effect.flip(fixture.run(cancelRequest(), "actor_other"));
      yield* Effect.flip(fixture.run(answerRequest(), "actor_other"));
      expect(yield* fixture.run(listRequest(), "actor_other")).toMatchObject({
        items: [],
      });
      expect(yield* databaseSnapshot(fixture.database)).toEqual(snapshot);
    }).pipe(Effect.scoped),
);

it.effect(
  "projects expiry on reads and rejects expired mutations without writes or revision bumps",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* fixture.run(
        createRequest("command_create", {
          expiresAt: "1970-01-01T00:00:01.000Z",
        }),
      );
      yield* TestClock.adjust("1 second");
      const before = yield* databaseSnapshot(fixture.database);
      expect(yield* fixture.run(showRequest())).toMatchObject({
        interaction: { lifecycleStatus: "expired", revision: "1" },
      });
      expect(
        yield* fixture.run(listRequest({ lifecycleStatus: "pending" })),
      ).toMatchObject({ items: [] });
      expect(
        yield* fixture.run(listRequest({ lifecycleStatus: "expired" })),
      ).toMatchObject({ items: [{ lifecycleStatus: "expired" }] });
      expect((yield* Effect.flip(fixture.run(answerRequest()))).code).toBe(
        "interaction_expired",
      );
      expect((yield* Effect.flip(fixture.run(cancelRequest()))).code).toBe(
        "interaction_expired",
      );
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
    }).pipe(Effect.scoped),
);

it.effect(
  "enforces eight effective pending questions and lets expiry free only pending capacity",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* Effect.forEach(
        Array.from({ length: 8 }, (_, index) => index),
        (index) =>
          fixture.run(
            createRequest(`command_${String(index)}`, {
              expiresAt: "1970-01-01T00:00:01.000Z",
            }),
          ),
      );
      const before = yield* databaseSnapshot(fixture.database);
      expect(
        (yield* Effect.flip(fixture.run(createRequest("command_ninth")))).code,
      ).toBe("saturated");
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
      yield* TestClock.adjust("1 second");
      expect(yield* fixture.run(createRequest("command_ninth"))).toMatchObject({
        delivery: "new",
      });
      expect(
        (yield* databaseSnapshot(fixture.database)).interactions,
      ).toHaveLength(9);
    }).pipe(Effect.scoped),
);

it.effect(
  "validates frozen selection membership and does not treat a Yes choice as an operation",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* fixture.run(
        createRequest("command_create", {
          kind: "selection",
          options: [
            { label: "Yes", optionId: "yes" },
            { label: "No", optionId: "no" },
          ],
        }),
      );
      const before = yield* databaseSnapshot(fixture.database);
      expect((yield* Effect.flip(fixture.run(answerRequest()))).code).toBe(
        "frame_invalid",
      );
      const selection = {
        ...answerRequest(),
        parameters: {
          ...answerRequest().parameters,
          answer: { kind: "selection" as const, optionIds: ["missing"] },
        },
      };
      expect((yield* Effect.flip(fixture.run(selection))).code).toBe(
        "frame_invalid",
      );
      expect(yield* databaseSnapshot(fixture.database)).toEqual(before);
      const response = yield* fixture.run({
        ...selection,
        parameters: {
          ...selection.parameters,
          answer: { kind: "selection", optionIds: ["yes"] },
        },
      });
      expect(response).toMatchObject({
        interaction: {
          activationId: JSON.parse("null"),
          answer: { kind: "selection", optionIds: ["yes"] },
          wakeDisposition: "record-only",
        },
      });
      expect((yield* databaseSnapshot(fixture.database)).sessions).toEqual(
        before.sessions,
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "serializes competing answer/cancel requests into one terminal record and one receipt",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* fixture.run(createRequest("command_create"));
      const outcomes = yield* Effect.all(
        [
          Effect.exit(fixture.run(answerRequest())),
          Effect.exit(fixture.run(cancelRequest())),
        ],
        { concurrency: "unbounded" },
      );
      expect(outcomes.filter(Exit.isSuccess)).toHaveLength(1);
      expect(outcomes.filter(Exit.isFailure)).toHaveLength(1);
      const snapshot = yield* databaseSnapshot(fixture.database);
      expect(snapshot.resolutions).toHaveLength(1);
      expect(snapshot.receipts).toHaveLength(2);
      expect(snapshot.events).toHaveLength(2);
    }).pipe(Effect.scoped),
);

it.effect(
  "rolls back creation, cursor initialization and receipt if the event cannot commit",
  () =>
    Effect.gen(function* () {
      const fixture = yield* interactionFixture;
      yield* Effect.sync(() => {
        fixture.database.exec(
          "CREATE TRIGGER reject_interaction_event BEFORE INSERT ON domain_events WHEN NEW.aggregate_type = 'interaction' BEGIN SELECT RAISE(ABORT,'fixture rejection'); END;",
        );
      });
      expect(
        (yield* Effect.flip(fixture.run(createRequest("command_create")))).code,
      ).toBe("storage_failed");
      const snapshot = yield* databaseSnapshot(fixture.database);
      expect(snapshot.interactions).toEqual([]);
      expect(snapshot.receipts).toEqual([]);
      expect(snapshot.events).toEqual([]);
      expect(
        yield* Effect.sync(() =>
          fixture.database
            .prepare(
              "SELECT value FROM storage_metadata WHERE key = 'interaction_cursor_secret_v1'",
            )
            .get(),
        ),
      ).toBeUndefined();
    }).pipe(Effect.scoped),
);
