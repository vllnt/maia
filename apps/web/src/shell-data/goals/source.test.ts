import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import type { Goal, GoalBoardState } from "../../preview-shell/goals";
import {
  failedWith,
  fakePage,
  refused,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import { goalOf, type ProjectBoard } from "./board";
import type { GoalStart } from "./commands";
import { boardTaskOf, FIXTURE_AT } from "./fixtures";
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
  submissions: new WeakMap(),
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

const AGENT = "agent_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

type Operation = {
  readonly method: string;
  readonly parameters: Record<string, unknown>;
};

/** The operation a request to the Node names, and its parameters. */
const operationIn = ({ body }: Pick<Sent, "body">) => {
  const { payload }: { readonly payload: Operation } = JSON.parse(body);
  return payload;
};

/** The Node's answer to `board.task.create` under `commandId`: a new ready task. */
const createdOf = (commandId: string) => ({
  commandId,
  delivery: "new",
  method: "board.task.create",
  receipt: {
    actorId: "actor_operator",
    aggregateRevision: "1",
    commandId,
    createdAt: FIXTURE_AT,
    eventCursor: "2",
    method: "board.task.create",
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "task_new", type: "board_task" },
    updatedAt: FIXTURE_AT,
  },
  task: {
    ...boardTaskOf({ id: "task_new", title: "Write the docs" }),
    text: "Write the docs",
  },
});

/** A Node that files each task, then refuses its assignment. */
const assignRefused = (sent: Sent) => {
  const { method, parameters } = operationIn(sent);
  return method === "board.task.create"
    ? succeeded(sent, createdOf(String(parameters.commandId)))
    : failedWith(sent, { code: "board_unavailable", message: "Busy." });
};

/** A Node that files each task, then never answers its assignment, which it may have made. */
const assignLost = (sent: Sent) => {
  const { method, parameters } = operationIn(sent);
  return method === "board.task.create"
    ? succeeded(sent, createdOf(String(parameters.commandId)))
    : failedWith(sent, { code: "outcome_unknown", message: "No answer." }, 503);
};

/** A Node that never answers, so it may have made each command. */
const lost = (sent: Sent) =>
  failedWith(sent, { code: "outcome_unknown", message: "No answer." }, 503);

/** A new task from the create line's draft `submission`, for `assigneeId`. */
const addFor = (submission: object, assigneeId: string) =>
  goalProgramOf(
    {
      goal: newGoal({ assigneeId, projectId: "project_one" }),
      kind: "add",
      submission,
    },
    CONTEXT,
  );

/** The command id the Node's create got, the assignment after it refused. */
const createIdOf = async (program: GoalProgram) => {
  const { bodies } = await run(program, assignRefused);
  return bodies
    .map((body) => operationIn({ body }))
    .find(({ method }) => method === "board.task.create")?.parameters.commandId;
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

  it("creates under the draft's own command id whoever the filter assigns it to, and a new draft of the same words under another", async () => {
    const draft = {};
    const first = await createIdOf(addFor(draft, AGENT));
    const retried = await createIdOf(addFor(draft, "actor_local_user"));
    const next = await createIdOf(addFor({}, AGENT));
    expect(first).toMatch(/^command_/u);
    expect(retried).toBe(first);
    expect(next).not.toBe(first);
  });

  it("names the filed task when its assignment goes unanswered, and sends that assignment again under its first command id", async () => {
    const { bodies, failure } = await run(addFor({}, AGENT), assignLost);
    expect(failure).toMatchObject({ filed: "task_new", unanswered: true });
    if (failure.again === undefined) throw new Error("No retry came back.");
    const retried = await run(failure.again, assignLost);
    const assigns = [...bodies, ...retried.bodies]
      .map((body) => operationIn({ body }))
      .filter(({ method }) => method === "board.task.assign")
      .map(({ parameters }) => parameters);
    expect(assigns).toHaveLength(2);
    expect(assigns[1]).toEqual(assigns[0]);
    expect(retried.bodies.join("\n")).not.toContain("board.task.create");
  });

  it("keeps a filed task's Retry under its command id and inputs while the Node never answers it", async () => {
    const { bodies, failure } = await run(
      goalProgramOf(
        {
          actor: ACTOR,
          assigneeId: AGENT,
          filed: true,
          goalId: "task_one",
          kind: "assign",
        },
        CONTEXT,
      ),
      lost,
    );
    expect(failure).toMatchObject({ filed: "task_one", unanswered: true });
    if (failure.again === undefined) throw new Error("No retry came back.");
    const retried = await run(failure.again, lost);
    expect(retried.bodies.map((body) => operationIn({ body }))).toEqual(
      bodies.map((body) => operationIn({ body })),
    );
  });

  it("tells a person whose create went unanswered to look for the task after a reload", async () => {
    const { failure } = await run(addFor({}, AGENT), lost);
    expect(failure.text).toContain(NOT_ON_NODE.reload);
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
