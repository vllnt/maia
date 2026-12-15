import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  HOME_01,
  makePageTestStore,
  OPERATOR,
  patch,
  SESSION_OF_PROJECT_01,
  setEditors,
  setText,
} from "../testing/store-fixture.js";

import {
  blockAtRevision,
  currentPage,
  lastWriterOf,
  listPageRows,
} from "./records.js";
import { requireReach } from "./scope.js";

const AT = "2026-12-04T09:00:00.000Z";

describe("Project page records", () => {
  it.effect("reads a block as it stood, within the history depth", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      yield* store.run(
        patch("command_1", [
          setEditors("blk_about", "first", ["agent:builder"]),
        ]),
      );
      yield* store.run(
        patch("command_3", [setText("blk_about", "second", "2")]),
        SESSION_OF_PROJECT_01,
      );
      const rows = store.store;
      const at = (revision: string, depth: number) =>
        blockAtRevision(rows, {
          blockId: "blk_about",
          depth,
          pageId: HOME_01,
          revision,
        });
      expect(at("2", 2)?.body).toEqual({ text: "first" });
      expect(at("1", 1)).toBeUndefined();
      expect(at("9", 64)).toBeUndefined();
      expect(currentPage(rows, HOME_01)?.row.revision).toBe("3");
      expect(lastWriterOf(rows, HOME_01, "blk_about")).toMatchObject({
        agent: "builder",
        sessionId: "session_child",
      });
      expect(lastWriterOf(rows, HOME_01, "blk_goal")).toMatchObject({
        principal: { id: "node", kind: "node" },
      });
    }),
  );

  it.effect("lists a Project's Pages and scopes a Session to its Project", () =>
    Effect.gen(function* () {
      const { database, store } = yield* makePageTestStore;
      const context = {
        caller: SESSION_OF_PROJECT_01,
        database,
        now: AT,
        store,
      };
      expect(listPageRows(store, "project_02").map(({ slug }) => slug)).toEqual(
        ["home"],
      );
      expect(() => {
        requireReach(context, "project_01");
      }).not.toThrow();
      expect(() => {
        requireReach(context, "project_02");
      }).toThrow(expect.objectContaining({ code: "role_denied" }));
      expect(() => {
        requireReach({ ...context, caller: OPERATOR }, "project_none");
      }).toThrow(expect.objectContaining({ code: "resource_not_found" }));
    }),
  );
});
