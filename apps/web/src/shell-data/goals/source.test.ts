import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import type { Goal, GoalBoardState } from "../../preview-shell/goals";
import { failedWith, fakePage, refused } from "../../testing/fake-page";

import { goalOf, type ProjectBoard } from "./board";
import type { GoalStart } from "./commands";
import { boardTaskOf } from "./fixtures";
import {
  type GoalContext,
  type GoalProgram,
  goalProgramOf,
  NOT_ON_NODE,
} from "./source";

const BOARDS: readonly ProjectBoard[] = [
  {
    projectId: "project_one",
    tasks: [boardTaskOf({ revision: "4" })],
    workspaceId: "workspace_one",
  },
];

const BOARD: GoalBoardState = {
  goals: [goalOf(boardTaskOf({ revision: "4" }), "project_one")],
  now: "2026-11-23T08:00:00.000Z",
  sessions: {},
};

/** The starts the dispatcher asked for, in order. */
const STARTS: GoalStart[] = [];

const CONTEXT: GoalContext = {
  agentIds: new Set(["agent_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]),
  board: BOARD,
  boards: BOARDS,
  start: (start) => {
    STARTS.push(start);
    return Effect.fail({ text: "stub start" });
  },
};

const ACTOR = "person-operator";

const newGoal = (fields: Partial<Goal>): Goal => ({
  ...goalOf(boardTaskOf({ id: "goal-new", title: "Write the docs" }), "x"),
  ...fields,
});

/** Runs a program on a page whose Node refuses every request (`answer`), and gives the failure and the requests sent. */
const run = async (program: GoalProgram, answer = refused) => {
  const page = fakePage(answer);
  const layer = Layer.succeed(Connection, makeConnection(page.platform));
  const failure = await Effect.runPromise(
    program.pipe(Effect.flip, Effect.provide(layer)),
  );
  return { bodies: page.sent.map(({ body }) => body), failure };
};

/** The change that sets a Node task's assignee, or returns it to the pool. */
const assign = (assigneeId?: string) =>
  goalProgramOf(
    {
      actor: ACTOR,
      goalId: "task_one",
      kind: "assign",
      ...(assigneeId === undefined ? {} : { assigneeId }),
    },
    CONTEXT,
  );

describe("goalProgramOf", () => {
  it("refuses a goal the Node has no board for, with the CLI line, and sends nothing", async () => {
    const refusals = await Promise.all(
      [
        { goal: newGoal({ projectId: undefined }), kind: "add" } as const,
        { goal: newGoal({ projectId: "project_other" }), kind: "add" } as const,
        { actor: ACTOR, goalId: "launch", kind: "cancel" } as const,
      ].map((change) => run(goalProgramOf(change, CONTEXT))),
    );
    expect(refusals.map(({ bodies }) => bodies)).toEqual([[], [], []]);
    expect(refusals.map(({ failure }) => failure.text)).toEqual([
      NOT_ON_NODE.organisation,
      NOT_ON_NODE.board("project_other"),
      NOT_ON_NODE.goal,
    ]);
    expect(NOT_ON_NODE.board("project_other")).toContain(
      "maia board tasks create --workspace",
    );
  });

  it("creates a Project goal on that Project's Workspace board under goals", async () => {
    const { bodies } = await run(
      goalProgramOf(
        {
          goal: newGoal({
            description: "For 1.8.",
            projectId: "project_one",
          }),
          kind: "add",
        },
        CONTEXT,
      ),
    );
    expect(bodies[0]).toContain('"method":"board.task.create"');
    expect(bodies[0]).toContain('"workspaceId":"workspace_one"');
    expect(bodies[0]).toContain('"path":"goals"');
    expect(bodies[0]).toContain(
      String.raw`"text":"Write the docs\n\nFor 1.8."`,
    );
    expect(bodies[0]).toContain('"priority":"normal"');
    expect(bodies[0]).not.toContain('"triage"');
  });

  it("files a new task in Triage at its priority", async () => {
    const { bodies } = await run(
      goalProgramOf(
        {
          goal: newGoal({
            priority: "urgent",
            projectId: "project_one",
            state: "triage",
          }),
          kind: "add",
        },
        CONTEXT,
      ),
    );
    expect(bodies[0]).toContain('"priority":"urgent"');
    expect(bodies[0]).toContain('"triage":true');
  });

  it("updates the text at the revision the editor opened on, and the priority and accept at the board's", async () => {
    const edit = await run(
      goalProgramOf(
        {
          actor: ACTOR,
          goalId: "task_one",
          kind: "update",
          revision: "3",
          text: "Ship the notes\n\nAll of them",
        },
        CONTEXT,
      ),
    );
    expect(edit.bodies[0]).toContain('"method":"board.task.update"');
    expect(edit.bodies[0]).toContain('"expectedRevision":"3"');
    expect(edit.bodies[0]).toContain(
      String.raw`"text":"Ship the notes\n\nAll of them"`,
    );
    const priority = await run(
      goalProgramOf(
        { actor: ACTOR, goalId: "task_one", kind: "update", priority: "high" },
        CONTEXT,
      ),
    );
    expect(priority.bodies[0]).toContain('"priority":"high"');
    expect(priority.bodies[0]).toContain('"expectedRevision":"4"');
    const accept = await run(
      goalProgramOf(
        { actor: ACTOR, goalId: "task_one", kind: "accept" },
        CONTEXT,
      ),
    );
    expect(accept.bodies[0]).toContain('"state":"accepted"');
  });

  it("says a stale revision in plain words with the reload hint", async () => {
    const { failure } = await run(
      goalProgramOf(
        {
          actor: ACTOR,
          goalId: "task_one",
          kind: "update",
          revision: "3",
          text: "Late edit",
        },
        CONTEXT,
      ),
      (sent) =>
        failedWith(sent, {
          code: "board_revision_conflict",
          message: "The task is at revision 4.",
        }),
    );
    expect(failure).toMatchObject({
      code: "board_revision_conflict",
      text: NOT_ON_NODE.stale,
    });
  });

  it("cancels and reopens at the revision the page read", async () => {
    const cancel = await run(
      goalProgramOf(
        { actor: ACTOR, goalId: "task_one", kind: "cancel" },
        CONTEXT,
      ),
    );
    expect(cancel.bodies[0]).toContain('"method":"board.task.cancel"');
    expect(cancel.bodies[0]).toContain('"expectedRevision":"4"');
    const reopen = await run(
      goalProgramOf(
        { actor: ACTOR, goalId: "task_one", kind: "reopen" },
        CONTEXT,
      ),
    );
    expect(reopen.bodies[0]).toContain('"method":"board.task.reopen"');
  });

  it("starts a Node goal in its Project at the revision the page read, with its title as the first message", async () => {
    const { bodies, failure } = await run(
      goalProgramOf(
        { actor: ACTOR, goalId: "task_one", kind: "start" },
        { ...CONTEXT, executor: "codex-cli" },
      ),
    );
    expect(failure).toEqual({ text: "stub start" });
    expect(bodies).toEqual([]);
    expect(STARTS.at(-1)).toEqual({
      executor: "codex-cli",
      projectId: "project_one",
      revision: "4",
      taskId: "task_one",
      text: "Ship the release notes",
    });
  });

  it("assigns a Node Agent or a person, and returns to the pool on none", async () => {
    const agent = await run(assign("agent_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    expect(agent.bodies[0]).toContain(
      '"assignee":"agent_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
    );
    const person = await run(assign("actor_local_user"));
    expect(person.bodies[0]).toContain('"personAssignee":"actor_local_user"');
    const pool = await run(assign());
    expect(pool.bodies[0]).toContain('"pool":true');
  });

  it("refuses Complete without asking the Node: the claimant holds the token", async () => {
    expect(
      await run(
        goalProgramOf(
          { actor: ACTOR, goalId: "task_one", kind: "complete" },
          CONTEXT,
        ),
      ),
    ).toEqual({ bodies: [], failure: { text: NOT_ON_NODE.complete } });
  });
});
