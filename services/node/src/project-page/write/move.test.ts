import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { sessionTestRecordedAt } from "../../testing/database/index.js";
import { ensureAgentMemoryPage, sessionPageCaller } from "../index.js";
import {
  createdPageId,
  createRelease,
  HOME_01,
  makePageTestStore,
} from "../testing/store-fixture.js";

const AGENT_X = "agent_0123456789abcdef0123456789abcdef";
const AGENT_Y = "agent_fedcba9876543210fedcba9876543210";

const ORCH_X = sessionPageCaller({
  actorId: "actor_local_user",
  agentId: AGENT_X,
  parentChain: [],
  projectId: "project_01",
  role: "orchestrator",
  sessionId: "session_orch_x",
});
const ORCH_Y = sessionPageCaller({
  actorId: "actor_local_user",
  agentId: AGENT_Y,
  parentChain: [],
  projectId: "project_01",
  role: "orchestrator",
  sessionId: "session_orch_y",
});
const AGENTLESS_ORCH = sessionPageCaller({
  actorId: "actor_local_user",
  parentChain: [],
  projectId: "project_01",
  role: "orchestrator",
  sessionId: "session_agentless",
});
const WORKER_X = sessionPageCaller({
  actorId: "actor_local_user",
  agentId: AGENT_X,
  parentChain: [],
  projectId: "project_01",
  role: "worker",
  sessionId: "session_worker_x",
});

const orderOf = (store: Effect.Success<typeof makePageTestStore>) =>
  store
    .run({
      method: "project.page.list",
      parameters: { projectId: "project_01" },
    })
    .pipe(
      Effect.map((result) =>
        result.method === "project.page.list"
          ? result.pages.map(({ id }) => id)
          : [],
      ),
    );

describe("project.page.move guards for Agent memory Pages", () => {
  it.effect(
    "refuses direct target, anchor, and intervening moves by Agent Y or agentless orchestrators, including archived memory",
    () =>
      Effect.gen(function* () {
        const store = yield* makePageTestStore;
        // Order: [Home (0), alpha (1), beta (2), AGENT_X (3), gamma (4)]
        const alpha = createdPageId(
          yield* store.run(createRelease("cmd_alpha", "alpha")),
        );
        const beta = createdPageId(
          yield* store.run(createRelease("cmd_beta", "beta")),
        );
        expect(
          ensureAgentMemoryPage(store.database, {
            agentId: AGENT_X,
            agentName: "Agent X",
            at: sessionTestRecordedAt,
            projectId: "project_01",
          }),
        ).toBe(true);
        const gamma = createdPageId(
          yield* store.run(createRelease("cmd_gamma", "gamma")),
        );

        const initial = [HOME_01, alpha, beta, AGENT_X, gamma];
        expect(yield* orderOf(store)).toEqual(initial);

        yield* Effect.forEach(
          [
            ["y", ORCH_Y],
            ["agentless", AGENTLESS_ORCH],
          ] as const,
          ([tag, caller]) =>
            Effect.gen(function* () {
              // Direct target: moving Agent X's memory Page
              expect(
                yield* Effect.flip(
                  store.run(
                    {
                      method: "project.page.move",
                      parameters: {
                        after: HOME_01,
                        commandId: `cmd_direct_${tag}`,
                        pageId: AGENT_X,
                        projectId: "project_01",
                      },
                    },
                    caller,
                  ),
                ),
              ).toMatchObject({ code: "role_denied" });

              // Anchor: moving an ordinary Page next to Agent X's memory Page
              expect(
                yield* Effect.flip(
                  store.run(
                    {
                      method: "project.page.move",
                      parameters: {
                        after: AGENT_X,
                        commandId: `cmd_anchor_${tag}`,
                        pageId: alpha,
                        projectId: "project_01",
                      },
                    },
                    caller,
                  ),
                ),
              ).toMatchObject({ code: "role_denied" });

              // Intervening: moving alpha after gamma shifts AGENT_X's position from 3 -> 2
              expect(
                yield* Effect.flip(
                  store.run(
                    {
                      method: "project.page.move",
                      parameters: {
                        after: gamma,
                        commandId: `cmd_intervene_${tag}`,
                        pageId: alpha,
                        projectId: "project_01",
                      },
                    },
                    caller,
                  ),
                ),
              ).toMatchObject({ code: "role_denied" });
            }),
        );

        // Worker of Agent X still lacks page move
        expect(
          yield* Effect.flip(
            store.run(
              {
                method: "project.page.move",
                parameters: {
                  after: HOME_01,
                  commandId: "cmd_worker_move",
                  pageId: AGENT_X,
                  projectId: "project_01",
                },
              },
              WORKER_X,
            ),
          ),
        ).toMatchObject({ code: "role_denied" });

        expect(yield* orderOf(store)).toEqual(initial);

        // Moving ordinary Pages before AGENT_X without shifting AGENT_X succeeds for Agent Y
        yield* store.run(
          {
            method: "project.page.move",
            parameters: {
              before: alpha,
              commandId: "cmd_safe_swap",
              pageId: beta,
              projectId: "project_01",
            },
          },
          ORCH_Y,
        );
        expect(yield* orderOf(store)).toEqual([
          HOME_01,
          beta,
          alpha,
          AGENT_X,
          gamma,
        ]);

        // Owner Agent X orchestrator and operator can move AGENT_X
        yield* store.run(
          {
            method: "project.page.move",
            parameters: {
              after: HOME_01,
              commandId: "cmd_owner_move",
              pageId: AGENT_X,
              projectId: "project_01",
            },
          },
          ORCH_X,
        );
        expect(yield* orderOf(store)).toEqual([
          HOME_01,
          AGENT_X,
          beta,
          alpha,
          gamma,
        ]);

        yield* store.run({
          method: "project.page.move",
          parameters: {
            after: gamma,
            commandId: "cmd_op_move",
            pageId: AGENT_X,
            projectId: "project_01",
          },
        });
        expect(yield* orderOf(store)).toEqual([
          HOME_01,
          beta,
          alpha,
          gamma,
          AGENT_X,
        ]);

        // Archived memory Page still returns role_denied (not page_archived) for Agent Y / agentless
        yield* store.run({
          method: "project.page.archive",
          parameters: {
            commandId: "cmd_archive_x",
            expectedRevision: "1",
            pageId: AGENT_X,
            projectId: "project_01",
          },
        });
        expect(
          yield* Effect.flip(
            store.run(
              {
                method: "project.page.move",
                parameters: {
                  after: HOME_01,
                  commandId: "cmd_archived_direct",
                  pageId: AGENT_X,
                  projectId: "project_01",
                },
              },
              ORCH_Y,
            ),
          ),
        ).toMatchObject({ code: "role_denied" });
        expect(
          yield* Effect.flip(
            store.run(
              {
                method: "project.page.move",
                parameters: {
                  after: AGENT_X,
                  commandId: "cmd_archived_anchor",
                  pageId: alpha,
                  projectId: "project_01",
                },
              },
              AGENTLESS_ORCH,
            ),
          ),
        ).toMatchObject({ code: "role_denied" });
      }),
  );
});
