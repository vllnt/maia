import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  createdPageId,
  createNotes,
  makePageTestStore,
  noteBlock,
  NOTES_SESSION,
  OPERATOR,
  readsOf,
  seedPersonTurn,
  seedRoutineTurn,
  seedTitledSession,
  setText,
} from "../testing/store-fixture.js";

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
