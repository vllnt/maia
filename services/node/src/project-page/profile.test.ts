import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { sessionTestRecordedAt } from "../testing/database.js";

import { readSessionOperatorProfile } from "./profile.js";
import {
  createdPageId,
  makePageTestStore,
  patch,
  SESSION_OF_PROJECT_01,
  setText,
} from "./testing/store-fixture.js";

const SESSION_ID = "session_profile";

const createProfile = {
  method: "project.page.create",
  parameters: {
    blocks: [
      {
        body: {
          columns: [{ key: "id", label: "Id", type: "text" }],
          rows: [["r-merge"]],
        },
        id: "blk_profile_rules",
        purpose: "Rules the person keeps.",
        type: "table",
      },
      {
        body: { text: "Drafts." },
        id: "blk_profile_proposals",
        keeper: "agent:builder",
        purpose: "Candidates the Project Session drafts.",
        type: "markdown",
      },
    ],
    commandId: "command_profile",
    projectId: "project_01",
    purpose: "How the operator works in this Project.",
    slug: "operator-profile",
    title: "Operator Profile",
  },
} as const;

/** The Page store with a Session of `project_01` the read starts from. */
const storeWithSession = Effect.gen(function* () {
  const store = yield* makePageTestStore;
  store.database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(SESSION_ID, sessionTestRecordedAt, sessionTestRecordedAt);
  return store;
});

describe("reading a Session's Operator Profile Page from SQLite", () => {
  it.effect(
    "reads nothing for an unknown Session or a Project without the Page",
    () =>
      Effect.gen(function* () {
        const store = yield* storeWithSession;
        expect(
          readSessionOperatorProfile(store.database, "session_missing"),
        ).toBeUndefined();
        expect(
          readSessionOperatorProfile(store.database, SESSION_ID),
        ).toBeUndefined();
      }),
  );

  it.effect(
    "reads each block with the writer the Node recorded, then the archived state",
    () =>
      Effect.gen(function* () {
        const store = yield* storeWithSession;
        const pageId = createdPageId(yield* store.run(createProfile));
        yield* store.run(
          patch(
            "command_draft",
            [setText("blk_profile_proposals", "Squash?")],
            {
              pageId,
            },
          ),
          SESSION_OF_PROJECT_01,
        );
        const active = readSessionOperatorProfile(store.database, SESSION_ID);
        expect(active?.archived).toBe(false);
        expect(active?.projectId).toBe("project_01");
        expect(
          active?.blocks.map(({ block, writer }) => [
            block.id,
            writer?.principal.kind,
            writer?.sessionId,
          ]),
        ).toEqual([
          ["blk_profile_rules", "person", undefined],
          ["blk_profile_proposals", "person", "session_child"],
        ]);
        yield* store.run({
          method: "project.page.archive",
          parameters: {
            commandId: "command_archive",
            expectedRevision: "2",
            pageId,
            projectId: "project_01",
          },
        });
        expect(
          readSessionOperatorProfile(store.database, SESSION_ID)?.archived,
        ).toBe(true);
      }),
  );
});
