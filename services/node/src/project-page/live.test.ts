import { it } from "@effect/vitest";
import type {
  LocalNodeSuccessResult,
  ProjectPageBlock,
  ProjectPageShowResult,
} from "@maiaos/protocol";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { DEFAULT_HOME } from "./home/index.js";
import {
  type BoundReadRequest,
  boundRequestOf,
  evaluateLiveBlocks,
  LIVE_READ_TIMEOUT,
  MAX_PROJECT_PAGE_LIVE_BYTES,
} from "./live.js";

type LiveBody = Extract<ProjectPageBlock, { readonly type: "live" }>["body"];

const PROJECT = "project_01";

const liveBlock = (id: string, body: LiveBody): ProjectPageBlock => ({
  body,
  id,
  keeper: "node",
  purpose: `The block ${id}.`,
  revision: "1",
  type: "live",
});

const shownWith = (
  blocks: readonly ProjectPageBlock[],
): ProjectPageShowResult => ({
  live: {},
  method: "project.page.show",
  metrics: {},
  page: {
    ...DEFAULT_HOME,
    blocks,
    createdAt: "2026-12-06T10:00:00.000Z",
    id: PROJECT,
    order: 0,
    projectId: PROJECT,
    revision: "1",
    schemaVersion: "maia.page/v1",
    slug: "home",
    updatedAt: "2026-12-06T10:00:00.000Z",
    updatedBy: { principal: { id: "node", kind: "node" } },
  },
  schema: "maia.page/v1",
  summary: "Home.",
});

describe("a live block's bound read", () => {
  it("reads goal.show as goal.list for the Page's Project, within the binding cap", () => {
    expect(
      boundRequestOf({ operation: "goal.show", view: "goal" }, PROJECT),
    ).toEqual({
      method: "goal.list",
      parameters: { limit: 50, projectId: PROJECT },
    });
    expect(
      boundRequestOf(
        {
          operation: "session.list",
          params: { limit: 5, projectId: PROJECT, state: "running" },
          view: "sessions",
        },
        PROJECT,
      ),
    ).toEqual({
      method: "session.list",
      parameters: { limit: 5, projectId: PROJECT, states: ["running"] },
    });
    expect(
      boundRequestOf({ operation: "inbox.list", view: "inbox" }, PROJECT),
    ).toEqual({ method: "inbox.list", parameters: { limit: 50 } });
  });

  it("reads a board block as every task of the Page's Project's Workspaces, held or not", () => {
    expect(
      boundRequestOf(
        {
          operation: "board.task.list",
          params: { state: "ready" },
          view: "board",
        },
        PROJECT,
      ),
    ).toEqual({
      method: "board.task.list",
      parameters: { inProjectId: PROJECT, limit: 50, state: "ready" },
    });
  });

  it("refuses another Project, a person's pull requests and a filter the read refuses", () => {
    expect(
      boundRequestOf(
        {
          operation: "board.task.list",
          params: { projectId: "project_02" },
          view: "board",
        },
        PROJECT,
      ),
    ).toEqual({ refused: "frame_invalid" });
    expect(
      boundRequestOf(
        { operation: "pr.status", view: "pull-requests" },
        PROJECT,
      ),
    ).toEqual({ refused: "command_not_implemented" });
    expect(
      boundRequestOf(
        { operation: "pr.status", view: "pull-requests" },
        PROJECT,
        "session_01",
      ),
    ).toEqual({ method: "pr.status", parameters: { sessionId: "session_01" } });
    expect(
      boundRequestOf(
        { operation: "goal.list", params: { state: "unknown" }, view: "goal" },
        PROJECT,
      ),
    ).toEqual({ refused: "frame_invalid" });
  });
});

describe("evaluating a shown Page's live blocks", () => {
  const goals: LocalNodeSuccessResult = {
    items: [],
    method: "goal.list",
    projectId: PROJECT,
  };

  it.effect(
    "answers each block with its result or the code that refused it, never failing the show",
    () =>
      Effect.gen(function* () {
        const seen: BoundReadRequest[] = [];
        const evaluated = yield* evaluateLiveBlocks(
          {
            read: (request) => {
              seen.push(request);
              return request.method === "goal.list"
                ? Effect.succeed(goals)
                : Effect.fail(
                    makeNodeRuntimeError("role_denied", "Not this role."),
                  );
            },
          },
          shownWith([
            liveBlock("blk_goal", { operation: "goal.list", view: "goal" }),
            liveBlock("blk_inbox", { operation: "inbox.list", view: "inbox" }),
            liveBlock("blk_foreign", {
              operation: "routine.list",
              params: { projectId: "project_02" },
              view: "routines",
            }),
          ]),
        );
        expect(evaluated.live).toEqual({
          ["blk_foreign"]: { refused: "frame_invalid" },
          ["blk_goal"]: { result: goals },
          ["blk_inbox"]: { refused: "role_denied" },
        });
        expect(seen.map(({ method }) => method).toSorted()).toEqual([
          "goal.list",
          "inbox.list",
        ]);
      }),
  );

  it.effect(
    "refuses a read that dies as internal_error and keeps the other blocks",
    () =>
      Effect.gen(function* () {
        const evaluated = yield* evaluateLiveBlocks(
          {
            read: (request) =>
              request.method === "goal.list"
                ? Effect.succeed(goals)
                : Effect.die(new Error("The read broke.")),
          },
          shownWith([
            liveBlock("blk_goal", { operation: "goal.list", view: "goal" }),
            liveBlock("blk_inbox", { operation: "inbox.list", view: "inbox" }),
          ]),
        );
        expect(evaluated.live).toEqual({
          ["blk_goal"]: { result: goals },
          ["blk_inbox"]: { refused: "internal_error" },
        });
      }),
  );

  it.effect(
    "refuses a read still running past its timeout as deadline_exceeded, and answers the show",
    () =>
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          evaluateLiveBlocks(
            {
              read: (request) =>
                request.method === "goal.list"
                  ? Effect.succeed(goals)
                  : Effect.never,
            },
            shownWith([
              liveBlock("blk_goal", { operation: "goal.list", view: "goal" }),
              liveBlock("blk_inbox", {
                operation: "inbox.list",
                view: "inbox",
              }),
            ]),
          ),
        );
        yield* TestClock.adjust(LIVE_READ_TIMEOUT);
        const evaluated = yield* Fiber.join(fiber);
        expect(evaluated.live).toEqual({
          ["blk_goal"]: { result: goals },
          ["blk_inbox"]: { refused: "deadline_exceeded" },
        });
      }),
  );

  it.effect(
    "refuses the blocks past the show's byte budget as frame_too_large",
    () =>
      Effect.gen(function* () {
        const big: LocalNodeSuccessResult = {
          items: [],
          method: "goal.list",
          projectId: `project_${"x".repeat(Math.ceil(MAX_PROJECT_PAGE_LIVE_BYTES / 2))}`,
        };
        const evaluated = yield* evaluateLiveBlocks(
          { read: () => Effect.succeed(big) },
          shownWith(
            ["blk_a", "blk_b", "blk_c"].map((id) =>
              liveBlock(id, { operation: "goal.list", view: "goal" }),
            ),
          ),
        );
        expect(evaluated.live.blk_a).toEqual({ result: big });
        expect(evaluated.live.blk_b).toEqual({ refused: "frame_too_large" });
        expect(evaluated.live.blk_c).toEqual({ refused: "frame_too_large" });
      }),
  );
});
