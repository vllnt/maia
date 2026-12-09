import { it } from "@effect/vitest";
import {
  MAX_PROJECT_PAGES,
  projectPageArchiveResultSchema,
  projectPageCreateResultSchema,
  projectPageHistoryResultSchema,
  projectPageListResultSchema,
  projectPagePatchResultSchema,
  projectPageRestoreResultSchema,
  projectPageShowResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { DEFAULT_HOME, insertHomePage } from "./home.js";
import type { ProjectPageResult } from "./stored/index.js";
import {
  createRelease,
  HOME_01,
  makePageTestStore,
  OPERATOR,
  pageEvents,
  patch,
  SESSION_OF_PROJECT_01,
  SESSION_OF_PROJECT_02,
  setEditors,
  setText,
  showHome,
} from "./testing/store-fixture.js";

const isMethod = <TMethod extends ProjectPageResult["method"]>(
  method: TMethod,
  result: ProjectPageResult,
): result is Extract<ProjectPageResult, { method: TMethod }> =>
  result.method === method;

/** The result of `method`, or a test failure naming what came back instead. */
const as = <TMethod extends ProjectPageResult["method"]>(
  method: TMethod,
  result: ProjectPageResult,
): Extract<ProjectPageResult, { method: TMethod }> => {
  if (isMethod(method, result)) return result;
  throw new Error(`Expected ${method}, got ${result.method}.`);
};

const applied = (result: ProjectPageResult) => {
  const value = as("project.page.patch", result);
  if (value.outcome !== "applied")
    throw new Error("Expected an applied patch.");
  return value;
};

const blockOf = (
  page: { readonly blocks: readonly { readonly id: string }[] },
  id: string,
) => page.blocks.find((block) => block.id === id);

describe("Project Pages store", () => {
  it.effect("shows the Home every Project has, at revision 1 by the Node", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      const shown = as("project.page.show", yield* store.run(showHome));
      expect(projectPageShowResultSchema.parse(shown)).toEqual(shown);
      expect(shown.page).toMatchObject({
        id: HOME_01,
        revision: "1",
        slug: "home",
        structureRevision: "1",
        updatedBy: { principal: { id: "node", kind: "node" } },
      });
      expect(shown.page.blocks).toEqual(DEFAULT_HOME.blocks);
      expect(shown.summary).toContain("blk_about (markdown)");
      const listed = as(
        "project.page.list",
        yield* store.run({
          method: "project.page.list",
          parameters: { projectId: "project_01" },
        }),
      );
      expect(
        projectPageListResultSchema.parse(listed).pages.map(({ slug }) => slug),
      ).toEqual(["home"]);
    }),
  );

  it.effect("lands two concurrent patches to different blocks", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      const [about, inbox] = yield* Effect.all(
        [
          store.run(
            patch("command_about", [setText("blk_about", "Ships Pages v1.")]),
          ),
          store.run(
            patch("command_inbox", [
              {
                blockId: "blk_inbox",
                body: {
                  operation: "inbox.list",
                  params: { limit: 5 },
                  view: "inbox",
                },
                expectedRevision: "1",
                op: "block.set",
                type: "live",
              },
            ]),
          ),
        ],
        { concurrency: "unbounded" },
      );
      expect(applied(about).blockIds).toEqual(["blk_about"]);
      expect(applied(inbox).blockIds).toEqual(["blk_inbox"]);
      const page = as("project.page.show", yield* store.run(showHome)).page;
      expect(page.revision).toBe("3");
      expect(page.structureRevision).toBe("1");
      expect(blockOf(page, "blk_about")).toMatchObject({
        body: { text: "Ships Pages v1." },
        revision: "2",
      });
      expect(blockOf(page, "blk_inbox")).toMatchObject({
        body: { params: { limit: 5 } },
        revision: "2",
      });
    }),
  );

  it.effect(
    "answers the second of two patches to one block with a conflict carrying the current block",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const results = yield* Effect.all(
          [
            store.run(
              patch("command_first", [setText("blk_about", "First writer.")]),
            ),
            store.run(
              patch("command_second", [setText("blk_about", "Second writer.")]),
            ),
          ],
          { concurrency: "unbounded" },
        );
        const outcomes = results.map((result) =>
          as("project.page.patch", result),
        );
        expect(outcomes.map(({ outcome }) => outcome).sort()).toEqual([
          "applied",
          "conflict",
        ]);
        const conflict = outcomes.find(({ outcome }) => outcome === "conflict");
        const winner = outcomes.find(({ outcome }) => outcome === "applied");
        if (conflict?.outcome !== "conflict" || winner?.outcome !== "applied")
          throw new Error("Expected one conflict and one applied patch.");
        expect(projectPagePatchResultSchema.parse(conflict)).toEqual(conflict);
        expect(conflict).toMatchObject({
          code: "page_revision_conflict",
          pageId: HOME_01,
          pageRevision: "2",
        });
        expect(conflict.conflicts).toEqual([
          {
            blockId: "blk_about",
            changedBy: { ...OPERATOR.actor, name: "Operator" },
            current: blockOf(winner.page, "blk_about"),
            diff: ["body.text"],
            expectedRevision: "1",
          },
        ]);
        expect(pageEvents(store.database)).toHaveLength(1);
      }),
  );

  it.effect(
    "restores an earlier revision as a new revision and keeps the history between",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        yield* store.run(
          patch("command_about", [setText("blk_about", "Changed.")]),
        );
        const restored = as(
          "project.page.restore",
          yield* store.run({
            method: "project.page.restore",
            parameters: {
              commandId: "command_restore",
              expectedRevision: "2",
              pageId: HOME_01,
              projectId: "project_01",
              toRevision: "1",
            },
          }),
        );
        expect(projectPageRestoreResultSchema.parse(restored)).toEqual(
          restored,
        );
        expect(restored.page.revision).toBe("3");
        expect(blockOf(restored.page, "blk_about")).toMatchObject({
          body: DEFAULT_HOME.blocks[0]?.body,
          revision: "3",
        });
        const history = as(
          "project.page.history",
          yield* store.run({
            method: "project.page.history",
            parameters: { pageId: HOME_01, projectId: "project_01" },
          }),
        );
        expect(projectPageHistoryResultSchema.parse(history)).toEqual(history);
        expect(
          history.entries.map(({ operation, revision }) => [
            revision,
            operation,
          ]),
        ).toEqual([
          ["3", "project.page.restore"],
          ["2", "project.page.patch"],
          ["1", "project.create"],
        ]);
        expect(history.entries[0]).toMatchObject({
          actor: OPERATOR.actor,
          commandId: "command_restore",
        });
        expect(history.entries[0]?.receiptId).toBe(restored.receipt.receiptId);
      }),
  );

  it.effect(
    "archives a Page, keeps its history and restores it; the Home stays",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const created = as(
          "project.page.create",
          yield* store.run(createRelease()),
        );
        expect(projectPageCreateResultSchema.parse(created)).toEqual(created);
        const archived = as(
          "project.page.archive",
          yield* store.run({
            method: "project.page.archive",
            parameters: {
              commandId: "command_archive",
              expectedRevision: "1",
              pageId: created.page.id,
              projectId: "project_01",
            },
          }),
        );
        expect(
          projectPageArchiveResultSchema.parse(archived).page,
        ).toMatchObject({ revision: "2", state: "archived" });
        const active = as(
          "project.page.list",
          yield* store.run({
            method: "project.page.list",
            parameters: { projectId: "project_01" },
          }),
        );
        expect(active.pages.map(({ slug }) => slug)).toEqual(["home"]);
        const all = as(
          "project.page.list",
          yield* store.run({
            method: "project.page.list",
            parameters: { includeArchived: true, projectId: "project_01" },
          }),
        );
        expect(all.pages.map(({ slug, state }) => [slug, state])).toEqual([
          ["home", "active"],
          ["release", "archived"],
        ]);
        const history = as(
          "project.page.history",
          yield* store.run({
            method: "project.page.history",
            parameters: { pageId: created.page.id, projectId: "project_01" },
          }),
        );
        expect(history.entries.map(({ operation }) => operation)).toEqual([
          "project.page.archive",
          "project.page.create",
        ]);
        const patched = yield* Effect.flip(
          store.run(
            patch("command_late", [setText("blk_ci", "x")], {
              pageId: created.page.id,
            }),
          ),
        );
        expect(patched).toMatchObject({ code: "page_archived" });
        const back = as(
          "project.page.restore",
          yield* store.run({
            method: "project.page.restore",
            parameters: {
              commandId: "command_back",
              expectedRevision: "2",
              pageId: created.page.id,
              projectId: "project_01",
              toRevision: "1",
            },
          }),
        );
        expect(back.page).toMatchObject({ revision: "3", state: "active" });
        const home = yield* Effect.flip(
          store.run({
            method: "project.page.archive",
            parameters: {
              commandId: "command_home",
              expectedRevision: "1",
              pageId: HOME_01,
              projectId: "project_01",
            },
          }),
        );
        expect(home).toMatchObject({ code: "page_home_required" });
      }),
  );

  it.effect(
    "refuses a Session another Project's Pages and names the Session on its own revisions",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const refused = yield* Effect.flip(
          store.run(
            {
              method: "project.page.show",
              parameters: { projectId: "project_02", slug: "home" },
            },
            SESSION_OF_PROJECT_01,
          ),
        );
        expect(refused).toMatchObject({ code: "role_denied" });
        const write = yield* Effect.flip(
          store.run(
            {
              method: "project.page.patch",
              parameters: {
                commandId: "command_other",
                ops: [setText("blk_about", "x")],
                pageId: "project_02",
                projectId: "project_02",
              },
            },
            SESSION_OF_PROJECT_01,
          ),
        );
        expect(write).toMatchObject({ code: "role_denied" });
        yield* store.run(
          patch("command_grant", [
            setEditors("blk_about", "About.", ["agent:builder"]),
          ]),
        );
        const own = applied(
          yield* store.run(
            patch("command_own", [setText("blk_about", "By a Session.", "2")]),
            SESSION_OF_PROJECT_01,
          ),
        );
        expect(own.page.updatedBy).toEqual({
          agent: "builder",
          name: "Agent builder",
          parentChain: ["session_parent"],
          principal: { id: "actor_local_user", kind: "person" },
          sessionId: "session_child",
        });
        const cross = yield* Effect.flip(
          store.run({
            method: "project.page.show",
            parameters: {
              pageId: "project_02",
              projectId: "project_01",
            },
          }),
        );
        expect(cross).toMatchObject({ code: "resource_not_found" });
      }),
  );

  it.effect(
    "replays a command ID with its first result and refuses it for other input",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const first = applied(
          yield* store.run(
            patch("command_once", [setText("blk_about", "Once.")]),
          ),
        );
        const again = applied(
          yield* store.run(
            patch("command_once", [setText("blk_about", "Once.")]),
          ),
        );
        expect(again).toEqual({ ...first, delivery: "duplicate" });
        expect(
          as("project.page.show", yield* store.run(showHome)).page.revision,
        ).toBe("2");
        const other = yield* Effect.flip(
          store.run(patch("command_once", [setText("blk_about", "Other.")])),
        );
        expect(other).toMatchObject({ code: "storage_conflict" });
        expect(pageEvents(store.database)).toEqual([
          {
            kind: "project.page.changed",
            payload: {
              blockIds: ["blk_about"],
              pageId: HOME_01,
              projectId: "project_01",
              revision: "2",
            },
          },
        ]);
      }),
  );

  it.effect(
    "adds, moves and archives blocks against the structure revision and never reuses a block id",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const stale = as(
          "project.page.patch",
          yield* store.run(
            patch(
              "command_stale",
              [{ before: "blk_about", blockId: "blk_goal", op: "block.move" }],
              { expectedStructureRevision: "2" },
            ),
          ),
        );
        expect(stale).toMatchObject({
          conflicts: [],
          outcome: "conflict",
          structure: { current: "1", expected: "2" },
        });
        const changed = applied(
          yield* store.run(
            patch(
              "command_layout",
              [
                { before: "blk_about", blockId: "blk_goal", op: "block.move" },
                {
                  blockId: "blk_routines",
                  expectedRevision: "1",
                  op: "block.archive",
                },
                {
                  after: "blk_goal",
                  block: {
                    body: { items: [{ label: "CI", tone: "green" }] },
                    id: "blk_health",
                    keeper: "node",
                    purpose: "Is the build healthy.",
                    type: "status",
                  },
                  op: "block.add",
                },
                { op: "page.set", title: "Overview" },
              ],
              { expectedStructureRevision: "1" },
            ),
          ),
        );
        expect(changed.page).toMatchObject({
          revision: "2",
          structureRevision: "2",
          title: "Overview",
        });
        expect(changed.page.blocks.map(({ id }) => id)).toEqual([
          "blk_goal",
          "blk_health",
          "blk_about",
          "blk_inbox",
          "blk_sessions",
          "blk_pull_requests",
        ]);
        const reused = yield* Effect.flip(
          store.run(
            patch(
              "command_reuse",
              [
                {
                  block: {
                    body: { items: [] },
                    id: "blk_routines",
                    keeper: "node",
                    purpose: "Again.",
                    type: "links",
                  },
                  op: "block.add",
                },
              ],
              { expectedStructureRevision: "2" },
            ),
          ),
        );
        expect(reused).toMatchObject({ code: "page_block_id_taken" });
        const archivedBlock = as(
          "project.page.patch",
          yield* store.run(
            patch("command_gone", [setText("blk_routines", "x")]),
          ),
        );
        expect(archivedBlock).toMatchObject({
          conflicts: [{ blockId: "blk_routines", diff: [] }],
          outcome: "conflict",
        });
      }),
  );

  it.effect(
    "adds a Page after the Home and refuses a slug the Project has",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        yield* store.run(createRelease());
        const taken = yield* Effect.flip(
          store.run(createRelease("command_again")),
        );
        expect(taken).toMatchObject({ code: "page_slug_taken" });
        const listed = as(
          "project.page.list",
          yield* store.run({
            method: "project.page.list",
            parameters: { projectId: "project_01" },
          }),
        );
        expect(listed.pages.map(({ order, slug }) => [slug, order])).toEqual([
          ["home", 0],
          ["release", 1],
        ]);
      }),
  );

  it.effect(
    "refuses a replay of a command from a Session of another Project",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        yield* store.run(
          patch("command_grant", [
            setEditors("blk_about", "About.", ["session:session_child"]),
          ]),
        );
        const change = patch("command_shared", [
          setText("blk_about", "Mine.", "2"),
        ]);
        yield* store.run(change, SESSION_OF_PROJECT_01);
        const create = createRelease("command_create_shared");
        yield* store.run(create, SESSION_OF_PROJECT_01);
        const replays = yield* Effect.forEach([change, create], (request) =>
          Effect.flip(store.run(request, SESSION_OF_PROJECT_02)),
        );
        expect(replays).toMatchObject([
          { code: "role_denied" },
          { code: "role_denied" },
        ]);
      }),
  );

  it.effect(
    "refuses to restore an archived Page past the active Page limit",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const create = (index: number) =>
          store.run({
            method: "project.page.create",
            parameters: {
              commandId: `command_page_${String(index)}`,
              projectId: "project_01",
              purpose: "One of many Pages.",
              slug: `page-${String(index)}`,
              title: `Page ${String(index)}`,
            },
          });
        const first = as("project.page.create", yield* create(1)).page;
        const others = Array.from(
          { length: MAX_PROJECT_PAGES - 2 },
          (_, offset) => offset + 2,
        );
        yield* Effect.forEach(others, create);
        const target = { pageId: first.id, projectId: "project_01" };
        yield* store.run({
          method: "project.page.archive",
          parameters: {
            ...target,
            commandId: "command_archive",
            expectedRevision: "1",
          },
        });
        yield* create(MAX_PROJECT_PAGES);
        const refused = yield* Effect.flip(
          store.run({
            method: "project.page.restore",
            parameters: {
              ...target,
              commandId: "command_restore",
              expectedRevision: "2",
              toRevision: "1",
            },
          }),
        );
        expect(refused).toMatchObject({ code: "page_limit_exceeded" });
      }),
  );

  it.effect(
    "lets a Session create, patch and restore callout, kv and chart blocks and refuses unbounded series",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const run = (request: Parameters<typeof store.run>[0]) =>
          store.run(request, SESSION_OF_PROJECT_01);
        const chart = {
          body: {
            kind: "line",
            series: [{ label: "p95", points: [12, 9, 9] }],
            summary: "CI time fell from 12 to 9 minutes.",
          },
          id: "blk_trend",
          purpose: "How CI time moves.",
          type: "chart",
        } as const;
        const created = as(
          "project.page.create",
          yield* run({
            method: "project.page.create",
            parameters: {
              blocks: [
                {
                  body: { text: "Freeze on Friday.", tone: "warn" },
                  id: "blk_note",
                  purpose: "What the team must know.",
                  type: "callout",
                },
                {
                  body: { items: [{ key: "Channel", value: "canary" }] },
                  id: "blk_env",
                  purpose: "Where the release runs.",
                  type: "kv",
                },
                chart,
                {
                  body: {
                    measuredAt: "2026-12-03T09:00:00.000Z",
                    sparkline: [14, 12, 9],
                    value: 9,
                  },
                  id: "blk_ci",
                  purpose: "How long CI takes.",
                  type: "metric",
                },
              ],
              commandId: "command_visual",
              projectId: "project_01",
              purpose: "Release health at a glance.",
              slug: "health",
              title: "Health",
            },
          }),
        ).page;
        const setChart = (points: readonly number[], commandId: string) =>
          patch(
            commandId,
            [
              {
                blockId: "blk_trend",
                body: { ...chart.body, series: [{ label: "p95", points }] },
                expectedRevision: "1",
                op: "block.set",
                type: "chart",
              },
            ],
            { pageId: created.id },
          );
        const refused = yield* Effect.forEach(
          [
            [Number.NaN],
            [Number.POSITIVE_INFINITY],
            Array.from({ length: 61 }, () => 1),
          ],
          (points, index) =>
            Effect.flip(run(setChart(points, `command_bad_${String(index)}`))),
        );
        expect(refused).toMatchObject([
          { code: "frame_invalid" },
          { code: "frame_invalid" },
          { code: "frame_invalid" },
        ]);
        applied(yield* run(setChart([8, 7], "command_chart")));
        const restored = as(
          "project.page.restore",
          yield* run({
            method: "project.page.restore",
            parameters: {
              commandId: "command_back",
              expectedRevision: "2",
              pageId: created.id,
              projectId: "project_01",
              toRevision: "1",
            },
          }),
        );
        expect(projectPageRestoreResultSchema.parse(restored)).toEqual(
          restored,
        );
        const shown = as(
          "project.page.show",
          yield* store.run({
            method: "project.page.show",
            parameters: { projectId: "project_01", slug: "health" },
          }),
        );
        expect(projectPageShowResultSchema.parse(shown)).toEqual(shown);
        expect(blockOf(shown.page, "blk_trend")).toMatchObject({
          body: chart.body,
          keeper: "session:session_child",
          revision: "3",
        });
        expect(shown.page.updatedBy).toMatchObject({
          agent: "builder",
          sessionId: "session_child",
        });
        expect(shown.page.blocks.map(({ type }) => type)).toEqual([
          "callout",
          "kv",
          "chart",
          "metric",
        ]);
      }),
  );

  it.effect("keeps the Home of a Project whose id has 128 characters", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      const projectId = `project_${"a".repeat(120)}`;
      store.database
        .prepare(
          `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
           SELECT ?, 'Long', 1, created_at, updated_at, container_id
           FROM projects WHERE project_id = 'project_01'`,
        )
        .run(projectId);
      insertHomePage(store.database, projectId, "2026-12-03T09:00:00.000Z");
      const home = as(
        "project.page.show",
        yield* store.run({
          method: "project.page.show",
          parameters: { projectId, slug: "home" },
        }),
      ).page;
      const changed = applied(
        yield* store.run({
          method: "project.page.patch",
          parameters: {
            commandId: "command_long",
            ops: [setText("blk_about", "A long id.")],
            pageId: home.id,
            projectId,
          },
        }),
      );
      expect(changed.receipt.target).toEqual({
        id: home.id,
        type: "project_page",
      });
      expect(home.id).toHaveLength(128);
    }),
  );
});
