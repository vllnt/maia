import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { nodeAutomationActorId } from "../../node-automation/index.js";
import { sessionTestRecordedAt } from "../../testing/database/index.js";
import {
  createdPageId,
  createNotes,
  makePageTestStore,
  noteBlock,
  NOTES_SESSION,
  OPERATOR,
  readsOf,
  setText,
} from "../testing/store-fixture.js";

/** A Session row in a Workspace no Session list of the Home shows, as a worktree Session's is. */
const seedTitledSession = (
  database: DatabaseSync,
  sessionId: string,
  title: string,
): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, title, revision, created_at, updated_at)
       VALUES (?, 'workspace_worktree', 1, 'pi', 'pi-rpc', 'running', ?, 1, ?, ?)`,
    )
    .run(sessionId, title, sessionTestRecordedAt, sessionTestRecordedAt);
  database.exec("PRAGMA foreign_keys = ON");
};

const ROUTINE_ID = `routine_${"a".repeat(32)}`;
const FIRE_ID = `fire_${"b".repeat(32)}`;

/** The paused routine "Morning digest" and its fire launching in `sessionId`. */
const seedRoutineFire = (database: DatabaseSync, sessionId: string): void => {
  const at = sessionTestRecordedAt;
  database
    .prepare(
      `INSERT INTO routines(routine_id, name, once_at, project_id, executor,
         prompt, state, confirmed_by, revision, created_at, updated_at)
       VALUES (?, 'Morning digest', ?, 'project_01', 'claude-code', 'Go.',
         'paused', 'actor_local_user', 1, ?, ?)`,
    )
    .run(ROUTINE_ID, at, at, at);
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome,
         session_id, recorded_at, updated_at)
       VALUES (?, ?, ?, 'launching', ?, ?, ?)`,
    )
    .run(FIRE_ID, ROUTINE_ID, at, sessionId, at, at);
};

/** A turn in `sessionId`; a running one carries its runtime turn. */
const seedTurn = (
  database: DatabaseSync,
  turn: {
    readonly commandId: string;
    readonly sessionId: string;
    readonly state: "queued" | "running";
    readonly turnId: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, revision, session_revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'Go.', NULLIF(?, ''), 1, 1, ?, ?)`,
    )
    .run(
      turn.turnId,
      turn.sessionId,
      turn.commandId,
      turn.state,
      turn.state === "running" ? `runtime_${turn.turnId}` : "",
      sessionTestRecordedAt,
      sessionTestRecordedAt,
    );
};

/**
 * The routine "Morning digest" and the first turn its fire sent to
 * `sessionId`, as its scheduler leaves them: the turn's command id is the
 * fire's id plus `.send`, and `sender` (the scheduler by default) sent it.
 */
const seedRoutineTurn = (
  database: DatabaseSync,
  input: {
    readonly sender?: string;
    readonly sessionId: string;
    readonly state: "queued" | "running";
  },
): string => {
  const commandId = `${FIRE_ID}.send`;
  database.exec("PRAGMA foreign_keys = OFF");
  seedRoutineFire(database, input.sessionId);
  seedTurn(database, { ...input, commandId, turnId: "turn_fire" });
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
         result_json, event_cursor, created_at, actor_id, target_type, target_id)
       VALUES (?, 'receipt_fire', 'turn.send', 'sha256:test', '{}', 1, ?, ?, 'session', ?)`,
    )
    .run(
      commandId,
      sessionTestRecordedAt,
      input.sender ?? nodeAutomationActorId("routine-scheduler", ROUTINE_ID),
      input.sessionId,
    );
  database.exec("PRAGMA foreign_keys = ON");
  return ROUTINE_ID;
};

/** A person's turn running in `sessionId`. */
const seedPersonTurn = (database: DatabaseSync, sessionId: string): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  seedTurn(database, {
    commandId: "command_person_turn",
    sessionId,
    state: "running",
    turnId: "turn_person",
  });
  database.exec("PRAGMA foreign_keys = ON");
};

const SESSION = NOTES_SESSION;

describe("who wrote a Page, by name", () => {
  it.effect(
    "names a Session in another Workspace by its title in show, list and history",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        seedTitledSession(
          store.database,
          SESSION.sessionId,
          "Release notes keeper",
        );
        const pageId = createdPageId(
          yield* store.runAsSession(SESSION, createNotes([noteBlock("blk_a")])),
        );

        const { history, listed, shown } = yield* readsOf(store, pageId);
        const named = {
          name: "Release notes keeper",
          principal: OPERATOR.actor.principal,
          sessionId: SESSION.sessionId,
        };
        expect(shown.updatedBy).toEqual(named);
        expect(listed).toEqual(named);
        expect(history).toEqual([named]);
      }),
  );

  it.effect("names the person and the Node, and a write's own answer", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      const home = yield* store.run({
        method: "project.page.show",
        parameters: { projectId: "project_01", slug: "home" },
      });
      if (home.method !== "project.page.show") throw new Error("show");
      expect(home.page.updatedBy.name).toBe("Maia");

      const created = yield* store.run(createNotes([noteBlock("blk_a")]));
      if (created.method !== "project.page.create") throw new Error("create");
      expect(created.page.updatedBy.name).toBe("Operator");
      const { shown } = yield* readsOf(store, createdPageId(created));
      expect(shown.updatedBy.name).toBe("Operator");
    }),
  );

  it.effect("stores no name, so a renamed Session reads by its new title", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      seedTitledSession(store.database, SESSION.sessionId, "Draft");
      const pageId = createdPageId(
        yield* store.runAsSession(SESSION, createNotes([noteBlock("blk_a")])),
      );
      store.database
        .prepare("UPDATE sessions SET title = 'Final' WHERE session_id = ?")
        .run(SESSION.sessionId);

      expect((yield* readsOf(store, pageId)).shown.updatedBy.name).toBe(
        "Final",
      );
      const stored = store.database
        .prepare("SELECT actor_json AS actor FROM project_page_revisions")
        .all()
        .map(({ actor }) => String(actor));
      expect(stored.some((actor) => actor.includes('"name"'))).toBe(false);
    }),
  );

  it.effect(
    "records the routine whose fire drives the turn, and names it",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        seedTitledSession(store.database, SESSION.sessionId, "Digest");
        const routineId = seedRoutineTurn(store.database, {
          sessionId: SESSION.sessionId,
          state: "running",
        });
        const pageId = createdPageId(
          yield* store.runAsSession(SESSION, createNotes([noteBlock("blk_a")])),
        );

        expect((yield* readsOf(store, pageId)).shown.updatedBy).toEqual({
          name: "Digest via routine Morning digest",
          principal: OPERATOR.actor.principal,
          routineId,
          sessionId: SESSION.sessionId,
        });
      }),
  );

  it.effect(
    "names no routine for a person's turn, even with a fire's turn queued behind it",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        seedTitledSession(store.database, SESSION.sessionId, "Digest");
        seedPersonTurn(store.database, SESSION.sessionId);
        seedRoutineTurn(store.database, {
          sessionId: SESSION.sessionId,
          state: "queued",
        });
        const pageId = createdPageId(
          yield* store.runAsSession(SESSION, createNotes([noteBlock("blk_a")])),
        );

        const { updatedBy } = (yield* readsOf(store, pageId)).shown;
        expect(updatedBy.routineId).toBeUndefined();
        expect(updatedBy.name).toBe("Digest");
      }),
  );

  it.effect(
    "names no routine for a turn a person sent with a fire's command id",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        seedTitledSession(store.database, SESSION.sessionId, "Digest");
        seedRoutineTurn(store.database, {
          sender: "actor_local_user",
          sessionId: SESSION.sessionId,
          state: "running",
        });
        const pageId = createdPageId(
          yield* store.runAsSession(SESSION, createNotes([noteBlock("blk_a")])),
        );
        const edited = yield* store.runAsSession(SESSION, {
          method: "project.page.patch",
          parameters: {
            commandId: "command_edit",
            ops: [setText("blk_a", "Final.")],
            pageId,
            projectId: "project_01",
          },
        });
        expect(edited.method).toBe("project.page.patch");

        const { history } = yield* readsOf(store, pageId);
        expect(history.map(({ routineId }) => routineId)).toEqual([
          undefined,
          undefined,
        ]);
      }),
  );
});
