import { it } from "@effect/vitest";
import {
  projectPageMoveResultSchema,
  type ProjectPagePatchOp,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { sessionTestRecordedAt } from "../../testing/database/index.js";
import { ensureAgentMemoryPage, sessionPageCaller } from "../index.js";
import type { ProjectPageRequest, ProjectPageResult } from "../stored/index.js";
import {
  createdPageId,
  createNotes,
  createRelease,
  HOME_01,
  HOME_02,
  makePageTestStore,
  noteBlock,
  NOTES_SESSION,
  OPERATOR,
  pageEvents,
  patch,
  readsOf,
  SESSION_OF_PROJECT_01 as ORCHESTRATOR,
  setEditors,
  setText,
  showHome,
  WORKER_OF_PROJECT_01 as WORKER,
} from "../testing/store-fixture.js";

const notes = (keeper: string, editors?: readonly string[]) =>
  ({
    block: {
      body: { text: "Agents write here." },
      ...(editors === undefined ? {} : { editors }),
      id: "blk_notes",
      keeper,
      purpose: "Notes the agents keep.",
      type: "markdown",
    },
    op: "block.add",
  }) as const satisfies ProjectPagePatchOp;

const addToHome = (commandId: string, op: ProjectPagePatchOp) =>
  patch(commandId, [op], { expectedStructureRevision: "1" });

const outcomeOf = (result: ProjectPageResult) =>
  result.method === "project.page.patch" ? result.outcome : result.method;

const denied = { code: "role_denied" } as const;

describe("what a Session may change on a Page (K1)", () => {
  it.effect(
    "lets an orchestrator add a block, refuses a worker it does not name, and lands a named editor's patch",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const added = yield* store.run(
          addToHome("command_add", notes("agent:builder")),
          ORCHESTRATOR,
        );
        expect(outcomeOf(added)).toBe("applied");
        const refused = yield* Effect.flip(
          store.run(
            patch("command_worker", [setText("blk_notes", "Mine now.")]),
            WORKER,
          ),
        );
        expect(refused).toMatchObject(denied);
        yield* store.run(
          patch("command_grant", [
            setEditors("blk_notes", "Agents write here.", ["agent:helper"]),
          ]),
          ORCHESTRATOR,
        );
        const landed = yield* store.run(
          patch("command_worker_again", [
            setText("blk_notes", "The helper wrote this.", "2"),
          ]),
          WORKER,
        );
        expect(outcomeOf(landed)).toBe("applied");
        const history = yield* store.run({
          method: "project.page.history",
          parameters: { limit: 1, pageId: HOME_01, projectId: "project_01" },
        });
        expect(history).toMatchObject({
          entries: [
            {
              actor: {
                agent: "helper",
                parentChain: ["session_child"],
                sessionId: "session_worker",
              },
              blockIds: ["blk_notes"],
              diffSummary: "set blk_notes",
            },
          ],
        });
      }),
  );

  it.effect(
    "answers a named editor's stale revision with a conflict and writes nothing",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        yield* store.run(
          addToHome(
            "command_add",
            notes("agent:builder", ["session:session_worker"]),
          ),
          ORCHESTRATOR,
        );
        yield* store.run(
          patch("command_first", [setText("blk_notes", "First.")]),
          WORKER,
        );
        const stale = yield* store.run(
          patch("command_stale", [setText("blk_notes", "Stale.")]),
          WORKER,
        );
        expect(stale).toMatchObject({
          conflicts: [{ blockId: "blk_notes", expectedRevision: "1" }],
          outcome: "conflict",
        });
      }),
  );

  it.effect(
    "keeps a block's grants, its archive and the layout from a Session that only edits it",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        yield* store.run(
          addToHome("command_add", notes("agent:builder", ["agent:helper"])),
          ORCHESTRATOR,
        );
        const attempts: readonly (readonly [string, ProjectPagePatchOp])[] = [
          [
            "hands_on",
            setEditors("blk_notes", "x", ["agent:helper", "agent:other"]),
          ],
          [
            "archive",
            {
              blockId: "blk_notes",
              expectedRevision: "1",
              op: "block.archive",
            },
          ],
        ];
        const refusals = yield* Effect.forEach(attempts, ([name, op]) =>
          Effect.flip(store.run(patch(`command_${name}`, [op]), WORKER)),
        );
        expect(refusals).toMatchObject([denied, denied]);
        const layout = yield* Effect.forEach(
          [
            notes("agent:helper"),
            { op: "page.set", title: "Mine" } as const,
            {
              after: "blk_about",
              blockId: "blk_notes",
              op: "block.move",
            } as const,
          ],
          (op, index) =>
            Effect.flip(
              store.run(
                patch(`command_layout_${String(index)}`, [op], {
                  expectedStructureRevision: "2",
                }),
                WORKER,
              ),
            ),
        );
        expect(layout).toMatchObject([denied, denied, denied]);
        const homeTitle = yield* Effect.flip(
          store.run(
            patch("command_title", [{ op: "page.set", title: "Ours" }], {
              expectedStructureRevision: "2",
            }),
            ORCHESTRATOR,
          ),
        );
        expect(homeTitle).toMatchObject(denied);
        const kept = yield* store
          .run(
            patch(
              "command_keeper",
              [
                { after: "blk_about", blockId: "blk_notes", op: "block.move" },
                {
                  blockId: "blk_about",
                  body: { text: "x" },
                  expectedRevision: "1",
                  op: "block.set",
                  type: "markdown",
                },
              ],
              { expectedStructureRevision: "2" },
            ),
            ORCHESTRATOR,
          )
          .pipe(Effect.flip);
        expect(kept).toMatchObject(denied);
      }),
  );

  it.effect("archives and sets the Pages a Session created, and no other", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      const own = yield* store.run(createRelease("command_own"), ORCHESTRATOR);
      if (own.method !== "project.page.create") throw new Error("create");
      const theirs = yield* store.run(
        createRelease("command_theirs", "theirs"),
      );
      if (theirs.method !== "project.page.create") throw new Error("create");
      const archive = (pageId: string, commandId: string) =>
        store.run(
          {
            method: "project.page.archive",
            parameters: {
              commandId,
              expectedRevision: "1",
              pageId,
              projectId: "project_01",
            },
          },
          ORCHESTRATOR,
        );
      expect(
        yield* Effect.flip(archive(theirs.page.id, "command_archive_theirs")),
      ).toMatchObject(denied);
      expect((yield* archive(own.page.id, "command_archive_own")).method).toBe(
        "project.page.archive",
      );
      const workerCreate = yield* Effect.flip(
        store.run(createRelease("command_worker"), WORKER),
      );
      expect(workerCreate).toMatchObject(denied);
    }),
  );

  it.effect("restores for a Session only what its patch could change", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      yield* store.run(
        addToHome("command_add", notes("agent:builder", ["agent:helper"])),
        ORCHESTRATOR,
      );
      yield* store.run(
        patch("command_helper", [setText("blk_notes", "Helper.")]),
        WORKER,
      );
      yield* store.run(
        patch("command_person", [setText("blk_about", "A person wrote.")]),
        OPERATOR,
      );
      const restore = (
        commandId: string,
        expectedRevision: string,
        toRevision: string,
      ) =>
        store.run(
          {
            method: "project.page.restore",
            parameters: {
              commandId,
              expectedRevision,
              pageId: HOME_01,
              projectId: "project_01",
              toRevision,
            },
          },
          WORKER,
        );
      expect(
        yield* Effect.flip(restore("command_back_far", "4", "3")),
      ).toMatchObject(denied);
      yield* store.run(
        patch("command_helper_two", [setText("blk_notes", "Helper two.", "2")]),
        WORKER,
      );
      const back = yield* restore("command_back_near", "5", "4");
      expect(back.method).toBe("project.page.restore");
    }),
  );

  it.effect(
    "orders the Project's Pages for an orchestrator, writes no Page revision and refuses a worker",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const first = yield* store.run(createRelease(), ORCHESTRATOR);
        if (first.method !== "project.page.create") throw new Error("create");
        const created = yield* store.run(
          createRelease("command_create_runbook", "runbook"),
          ORCHESTRATOR,
        );
        if (created.method !== "project.page.create") throw new Error("create");
        const move = {
          method: "project.page.move",
          parameters: {
            before: first.page.id,
            commandId: "command_move",
            pageId: created.page.id,
            projectId: "project_01",
          },
        } as const;
        const moved = yield* store.run(move, ORCHESTRATOR);
        expect(projectPageMoveResultSchema.parse(moved)).toEqual(moved);
        expect(moved).toMatchObject({
          delivery: "new",
          pages: [
            { order: 0, revision: "1", slug: "home" },
            { order: 1, revision: "1", slug: "runbook" },
            { order: 2, revision: "1", slug: "release" },
          ],
        });
        expect((yield* store.run(move, ORCHESTRATOR)).method).toBe(
          "project.page.move",
        );
        expect(yield* store.run(move, ORCHESTRATOR)).toMatchObject({
          delivery: "duplicate",
        });
        expect(
          yield* Effect.flip(
            store.run(
              {
                ...move,
                parameters: { ...move.parameters, commandId: "command_worker" },
              },
              WORKER,
            ),
          ),
        ).toMatchObject(denied);
        expect(pageEvents(store.database).at(-1)).toEqual({
          kind: "project.page.moved",
          payload: { pageId: created.page.id, projectId: "project_01" },
        });
      }),
  );

  it.effect(
    "writes nothing when one op of a patch is refused, and lets a worker archive a block it keeps",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        yield* store.run(
          addToHome("command_add", notes("agent:helper")),
          ORCHESTRATOR,
        );
        const mixed = yield* Effect.flip(
          store.run(
            patch("command_mixed", [
              setText("blk_notes", "Allowed."),
              setText("blk_about", "Refused."),
            ]),
            WORKER,
          ),
        );
        expect(mixed).toMatchObject(denied);
        const home = yield* store.run(showHome);
        if (home.method !== "project.page.show") throw new Error("show");
        expect(home.page.revision).toBe("2");
        const archived = yield* store.run(
          patch(
            "command_archive_own",
            [
              {
                blockId: "blk_notes",
                expectedRevision: "1",
                op: "block.archive",
              },
            ],
            { expectedStructureRevision: "2" },
          ),
          WORKER,
        );
        expect(outcomeOf(archived)).toBe("applied");
      }),
  );

  it.effect(
    "answers a refused change with role_denied before a stale revision, and refuses a restore that changes nothing",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const home = yield* store.run(showHome);
        if (home.method !== "project.page.show") throw new Error("show");
        const about = home.page.blocks.find(({ id }) => id === "blk_about");
        if (about?.type !== "markdown") throw new Error("about");
        yield* store.run(
          patch("command_away", [setText("blk_about", "Away.")]),
          OPERATOR,
        );
        yield* store.run(
          patch("command_back", [setText("blk_about", about.body.text, "2")]),
          OPERATOR,
        );
        const restore = (commandId: string, expectedRevision: string) =>
          Effect.flip(
            store.run(
              {
                method: "project.page.restore",
                parameters: {
                  commandId,
                  expectedRevision,
                  pageId: HOME_01,
                  projectId: "project_01",
                  toRevision: "2",
                },
              },
              WORKER,
            ),
          );
        expect(yield* restore("command_stale", "1")).toMatchObject(denied);
        const archive = yield* Effect.flip(
          store.run(
            {
              method: "project.page.archive",
              parameters: {
                commandId: "command_archive_stale",
                expectedRevision: "1",
                pageId: HOME_01,
                projectId: "project_01",
              },
            },
            WORKER,
          ),
        );
        expect(archive).toMatchObject(denied);
        const unchanged = yield* Effect.flip(
          store.run(
            {
              method: "project.page.restore",
              parameters: {
                commandId: "command_nothing",
                expectedRevision: "3",
                pageId: HOME_01,
                projectId: "project_01",
                toRevision: "1",
              },
            },
            ORCHESTRATOR,
          ),
        );
        expect(unchanged).toMatchObject({ code: "frame_invalid" });
      }),
  );

  it.effect(
    "keeps the Home first: refuses a Page before it and the Home itself",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const created = yield* store.run(createRelease(), ORCHESTRATOR);
        if (created.method !== "project.page.create") throw new Error("create");
        const run = (
          commandId: string,
          pageId: string,
          place: { readonly after: string } | { readonly before: string },
        ) =>
          store.run(
            {
              method: "project.page.move",
              parameters: {
                ...place,
                commandId,
                pageId,
                projectId: "project_01",
              },
            },
            ORCHESTRATOR,
          );
        const home = { code: "page_home_required" } as const;
        expect(
          yield* Effect.flip(
            run("command_before_home", created.page.id, { before: HOME_01 }),
          ),
        ).toMatchObject(home);
        expect(
          yield* Effect.flip(
            run("command_home_after", HOME_01, { after: created.page.id }),
          ),
        ).toMatchObject(home);
        expect(
          yield* run("command_after_home", created.page.id, { after: HOME_01 }),
        ).toMatchObject({
          pages: [{ slug: "home" }, { slug: "release" }],
        });
      }),
  );

  it.effect("moves no Page of another Project", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      const moved = yield* Effect.flip(
        store.run(
          {
            method: "project.page.move",
            parameters: {
              after: HOME_01,
              commandId: "command_move_other",
              pageId: HOME_02,
              projectId: "project_01",
            },
          },
          ORCHESTRATOR,
        ),
      );
      expect(moved).toMatchObject({ code: "resource_not_found" });
    }),
  );
});

const blockState = (
  blocks: readonly {
    readonly id: string;
    readonly keeper: string;
    readonly revision: string;
  }[],
) => blocks.map(({ id, keeper, revision }) => ({ id, keeper, revision }));

describe("the keeper of a Session's new block", () => {
  it.effect(
    "defaults to the Session, which then edits the blocks it created and added",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const pageId = createdPageId(
          yield* store.runAsSession(
            NOTES_SESSION,
            createNotes([noteBlock("blk_notes")]),
          ),
        );
        const added = yield* store.runAsSession(NOTES_SESSION, {
          method: "project.page.patch",
          parameters: {
            commandId: "command_add",
            expectedStructureRevision: "1",
            ops: [{ block: noteBlock("blk_more"), op: "block.add" }],
            pageId,
            projectId: "project_01",
          },
        });
        expect(added.method).toBe("project.page.patch");

        const edited = yield* store.runAsSession(NOTES_SESSION, {
          method: "project.page.patch",
          parameters: {
            commandId: "command_edit",
            ops: [setText("blk_notes", "Final."), setText("blk_more", "More.")],
            pageId,
            projectId: "project_01",
          },
        });
        expect(edited.method).toBe("project.page.patch");
        expect(
          blockState((yield* readsOf(store, pageId)).shown.blocks),
        ).toEqual([
          {
            id: "blk_notes",
            keeper: "session:session_worktree",
            revision: "2",
          },
          { id: "blk_more", keeper: "session:session_worktree", revision: "2" },
        ]);
      }),
  );

  it.effect("defaults to the person for a person's new block", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      const pageId = createdPageId(
        yield* store.run(createNotes([noteBlock("blk_notes")])),
      );
      expect((yield* readsOf(store, pageId)).shown.blocks[0]?.keeper).toBe(
        "person:actor_local_user",
      );
    }),
  );

  it.effect("refuses a Session that names node, and changes nothing", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      const before = pageEvents(store.database);
      const refused = yield* Effect.flip(
        store.runAsSession(
          NOTES_SESSION,
          createNotes([noteBlock("blk_notes", "node")]),
        ),
      );
      expect(refused).toMatchObject({
        code: "role_denied",
        message: expect.stringContaining(
          "Leave keeper out to keep it yourself",
        ),
      });
      expect(pageEvents(store.database)).toEqual(before);

      const pageId = createdPageId(
        yield* store.runAsSession(
          NOTES_SESSION,
          createNotes([noteBlock("blk_notes")]),
        ),
      );
      const handed = yield* Effect.flip(
        store.runAsSession(NOTES_SESSION, {
          method: "project.page.patch",
          parameters: {
            commandId: "command_hand",
            ops: [
              {
                blockId: "blk_notes",
                body: { text: "Mine." },
                expectedRevision: "1",
                keeper: "node",
                op: "block.set",
                type: "markdown",
              },
            ],
            pageId,
            projectId: "project_01",
          },
        }),
      );
      expect(handed).toMatchObject({ code: "role_denied" });
      expect((yield* readsOf(store, pageId)).shown.revision).toBe("1");
    }),
  );

  it.effect("lets a person name node", () =>
    Effect.gen(function* () {
      const store = yield* makePageTestStore;
      const pageId = createdPageId(
        yield* store.run(createNotes([noteBlock("blk_notes", "node")])),
      );
      expect((yield* readsOf(store, pageId)).shown.blocks[0]?.keeper).toBe(
        "node",
      );
    }),
  );

  it.effect(
    "reserves agent-<hex>-memory on create across all callers and guards patch, archive, and restore by owner Agent",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const agentX = "agent_0123456789abcdef0123456789abcdef";
        const agentY = "agent_fedcba9876543210fedcba9876543210";
        const slugX = "agent-0123456789abcdef0123456789abcdef-memory";
        const workerX = sessionPageCaller({
          actorId: "actor_local_user",
          agentId: agentX,
          parentChain: [],
          projectId: "project_01",
          role: "worker",
          sessionId: "session_worker_x",
        });
        const orchX = sessionPageCaller({
          actorId: "actor_local_user",
          agentId: agentX,
          parentChain: [],
          projectId: "project_01",
          role: "orchestrator",
          sessionId: "session_orch_x",
        });
        const orchY = sessionPageCaller({
          actorId: "actor_local_user",
          agentId: agentY,
          parentChain: [],
          projectId: "project_01",
          role: "orchestrator",
          sessionId: "session_orch_y",
        });
        const agentlessOrch = sessionPageCaller({
          actorId: "actor_local_user",
          parentChain: [],
          projectId: "project_01",
          role: "orchestrator",
          sessionId: "session_agentless",
        });

        // Nobody (including operator) may pre-claim the reserved memory slug via create
        expect(
          yield* Effect.flip(
            store.run(createRelease("cmd_op_claim", slugX), OPERATOR),
          ),
        ).toMatchObject({ code: "frame_invalid" });
        yield* Effect.forEach(
          [
            ["orch_x", orchX],
            ["orch_y", orchY],
            ["agentless", agentlessOrch],
            ["worker_x", workerX],
          ] as const,
          ([tag, caller]) =>
            Effect.gen(function* () {
              expect(
                yield* Effect.flip(
                  store.run(createRelease(`cmd_claim_${tag}`, slugX), caller),
                ),
              ).toMatchObject(denied);
            }),
        );

        // Seed Agent X's memory Page as Node
        expect(
          ensureAgentMemoryPage(store.database, {
            agentId: agentX,
            agentName: "Agent X",
            at: sessionTestRecordedAt,
            projectId: "project_01",
          }),
        ).toBe(true);

        // Worker and orchestrator of Agent X can edit blk_memory; new block defaults keeper to agent:<X>
        expect(
          outcomeOf(
            yield* store.run(
              patch(
                "cmd_wx_set",
                [setText("blk_memory", "Worker X note.", "1")],
                { pageId: agentX },
              ),
              workerX,
            ),
          ),
        ).toBe("applied");
        expect(
          outcomeOf(
            yield* store.run(
              patch(
                "cmd_ox_add_and_set",
                [
                  setText("blk_memory", "Orch X note.", "2"),
                  { block: noteBlock("blk_extra"), op: "block.add" },
                ],
                { expectedStructureRevision: "1", pageId: agentX },
              ),
              orchX,
            ),
          ),
        ).toBe("applied");
        expect(
          (yield* readsOf(store, agentX)).shown.blocks.find(
            ({ id }) => id === "blk_extra",
          )?.keeper,
        ).toBe(`agent:${agentX}`);

        // Agent Y and agentless orchestrators fail with role_denied on add, set, archive, restore
        yield* Effect.forEach(
          [
            ["y", orchY],
            ["agentless", agentlessOrch],
          ] as const,
          ([tag, caller]) =>
            Effect.gen(function* () {
              expect(
                yield* Effect.flip(
                  store.run(
                    patch(
                      `cmd_add_${tag}`,
                      [{ block: noteBlock("blk_bad"), op: "block.add" }],
                      {
                        expectedStructureRevision: "2",
                        pageId: agentX,
                      },
                    ),
                    caller,
                  ),
                ),
              ).toMatchObject(denied);
              expect(
                yield* Effect.flip(
                  store.run(
                    patch(
                      `cmd_set_${tag}`,
                      [setText("blk_memory", "Hijack.", "3")],
                      {
                        pageId: agentX,
                      },
                    ),
                    caller,
                  ),
                ),
              ).toMatchObject(denied);
              expect(
                yield* Effect.flip(
                  store.run(
                    {
                      method: "project.page.archive",
                      parameters: {
                        commandId: `cmd_arch_${tag}`,
                        expectedRevision: "3",
                        pageId: agentX,
                        projectId: "project_01",
                      },
                    },
                    caller,
                  ),
                ),
              ).toMatchObject(denied);
              expect(
                yield* Effect.flip(
                  store.run(
                    {
                      method: "project.page.restore",
                      parameters: {
                        commandId: `cmd_rest_${tag}`,
                        expectedRevision: "3",
                        pageId: agentX,
                        projectId: "project_01",
                        toRevision: "99",
                      },
                    },
                    caller,
                  ),
                ),
              ).toMatchObject(denied);
            }),
        );

        // Operator archives and restores the seeded memory Page; while archived, Y/agentless still get role_denied
        yield* store.run({
          method: "project.page.archive",
          parameters: {
            commandId: "cmd_op_archive",
            expectedRevision: "3",
            pageId: agentX,
            projectId: "project_01",
          },
        });
        expect(
          yield* Effect.flip(
            store.run(
              patch(
                "cmd_y_archived_patch",
                [setText("blk_memory", "No.", "3")],
                {
                  pageId: agentX,
                },
              ),
              orchY,
            ),
          ),
        ).toMatchObject(denied);
        expect(
          yield* Effect.flip(
            store.run(
              {
                method: "project.page.restore",
                parameters: {
                  commandId: "cmd_agentless_archived_restore",
                  expectedRevision: "4",
                  pageId: agentX,
                  projectId: "project_01",
                  toRevision: "3",
                },
              },
              agentlessOrch,
            ),
          ),
        ).toMatchObject(denied);
        const restored = yield* store.run({
          method: "project.page.restore",
          parameters: {
            commandId: "cmd_op_restore",
            expectedRevision: "4",
            pageId: agentX,
            projectId: "project_01",
            toRevision: "3",
          },
        });
        expect(restored.method).toBe("project.page.restore");
        expect((yield* readsOf(store, agentX)).shown.state).toBe("active");
      }),
  );
});

const rulesTable = (rule: string) =>
  ({
    columns: [
      { key: "id", label: "Id", type: "text" },
      { key: "slot", label: "Slot", type: "text" },
      { key: "rule", label: "Rule", type: "text" },
    ],
    rows: [["r-merge", "workflow.git.merge", rule]],
  }) as const;

const createProfile = (
  commandId: string,
  editors: readonly string[] = [],
): ProjectPageRequest => ({
  method: "project.page.create",
  parameters: {
    blocks: [
      {
        body: rulesTable("Squash merge."),
        editors,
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
    commandId,
    projectId: "project_01",
    purpose: "How the operator works in this Project.",
    slug: "operator-profile",
    title: "Operator Profile",
  },
});

describe("only a person authors the Operator Profile Page", () => {
  it.effect(
    "refuses a Session's create, archive, restore and move of the reserved slug",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        expect(
          yield* Effect.flip(store.run(createProfile("cmd_s"), ORCHESTRATOR)),
        ).toMatchObject(denied);
        const pageId = createdPageId(yield* store.run(createProfile("cmd_p")));
        const page = { pageId, projectId: "project_01" };
        const archive: ProjectPageRequest = {
          method: "project.page.archive",
          parameters: { ...page, commandId: "c1", expectedRevision: "1" },
        };
        const refusals: readonly ProjectPageRequest[] = [
          archive,
          {
            method: "project.page.restore",
            parameters: {
              ...page,
              commandId: "c2",
              expectedRevision: "1",
              toRevision: "1",
            },
          },
          {
            method: "project.page.move",
            parameters: { ...page, after: HOME_01, commandId: "c3" },
          },
        ];
        yield* Effect.forEach(refusals, (request) =>
          Effect.flip(store.run(request, ORCHESTRATOR)).pipe(
            Effect.map((error) => {
              expect(error).toMatchObject(denied);
            }),
          ),
        );
        const archived = yield* store.run(archive);
        expect(archived.method).toBe("project.page.archive");
      }),
  );

  it.effect(
    "refuses a granted Session's write or add of a rules or settings block, and lands its own block",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        const pageId = createdPageId(
          yield* store.run(createProfile("cmd_p", ["agent:builder"])),
        );
        const setRules: ProjectPagePatchOp = {
          blockId: "blk_profile_rules",
          body: rulesTable("Rebase."),
          expectedRevision: "1",
          op: "block.set",
          type: "table",
        };
        const addSettings: ProjectPagePatchOp = {
          block: {
            body: { items: [{ key: "inherit", value: "full" }] },
            id: "blk_profile_settings",
            keeper: "person:actor_local_user",
            purpose: "Settings.",
            type: "kv",
          },
          op: "block.add",
        };
        const addRules: ProjectPagePatchOp = {
          block: {
            body: rulesTable("Rebase."),
            id: "blk_profile_rules_2",
            purpose: "More rules.",
            type: "table",
          },
          op: "block.add",
        };
        const retitle: ProjectPagePatchOp = { op: "page.set", title: "Mine" };
        const refused = [setRules, addSettings, addRules, retitle];
        yield* Effect.forEach(refused, (op, at) =>
          Effect.flip(
            store.run(
              patch(`cmd_s_${String(at)}`, [op], {
                expectedStructureRevision: "1",
                pageId,
              }),
              ORCHESTRATOR,
            ),
          ).pipe(
            Effect.map((error) => {
              expect(error).toMatchObject(denied);
            }),
          ),
        );
        const own = yield* store.run(
          patch("cmd_own", [setText("blk_profile_proposals", "Squash?")], {
            pageId,
          }),
          ORCHESTRATOR,
        );
        expect(outcomeOf(own)).toBe("applied");
        const person = yield* store.run(
          patch("cmd_person", [setRules], { pageId }),
        );
        expect(outcomeOf(person)).toBe("applied");
      }),
  );
});
