import { describe, expect, it } from "vitest";

import { EMPTY_DATA, type PreviewData } from "../../preview-shell";
import { entryOf } from "../../testing/session-fixtures";

import {
  actorIdOf,
  GOAL_LABEL,
  goalBoardOf,
  goalOf,
  taskOf,
  withThread,
} from "./board";
import { boardMessageOf, boardTaskOf, claimOf, FIXTURE_AT } from "./fixtures";

const sessionFor = (id: string, createdAt: string, taskId = "task_one") =>
  entryOf({ createdAt, id, labels: { [GOAL_LABEL]: taskId } });

describe("goalOf", () => {
  it("maps a ready task to a goal of its Project, with the protocol's fields and empty prototype ones", () => {
    expect(
      goalOf(
        boardTaskOf({
          assignee: "agent_triage",
          labels: [
            { key: "area", value: "billing" },
            { key: "urgent", value: "" },
          ],
          needs: ["task_zero"],
          state: "waiting",
        }),
        "project_one",
      ),
    ).toEqual({
      activity: [
        {
          actorId: "actor_operator",
          at: FIXTURE_AT,
          id: "task_one-created",
          text: "Created the goal",
        },
      ],
      assigneeId: "agent_triage",
      createdAt: FIXTURE_AT,
      description: "",
      id: "task_one",
      labels: [{ key: "area", value: "billing" }, { key: "urgent" }],
      needs: ["task_zero"],
      path: "goals",
      priority: "normal",
      projectId: "project_one",
      reviewerIds: [],
      sessionIds: [],
      state: "waiting",
      title: "Ship the release notes",
      updatedAt: FIXTURE_AT,
      watcherIds: [],
    });
  });

  it("links the Sessions labelled for the task, oldest first, and the newest holds the person's claim", () => {
    const goal = goalOf(
      boardTaskOf({
        claim: claimOf({ id: "actor_operator", kind: "person" }),
        state: "claimed",
      }),
      "project_one",
      [
        sessionFor("session_new", "2026-11-23T09:00:00.000Z"),
        sessionFor("session_old", "2026-11-23T07:00:00.000Z"),
        sessionFor("session_other", "2026-11-23T07:30:00.000Z", "task_two"),
      ],
    );
    expect(goal.sessionIds).toEqual(["session_old", "session_new"]);
    expect(goal.sessionId).toBe("session_new");
  });

  it("names the claimant's own Session when an Agent's Session claimed the task", () => {
    const goal = goalOf(
      boardTaskOf({
        claim: claimOf({
          agent: "reviewer",
          kind: "session",
          sessionId: "session_agent",
          via: { id: "actor_operator", kind: "person" },
        }),
        state: "claimed",
      }),
      "project_one",
    );
    expect(goal.sessionId).toBe("session_agent");
    expect(goal.sessionIds).toEqual(["session_agent"]);
  });

  it("holds no Session while the task is not claimed", () => {
    const goal = goalOf(boardTaskOf({ state: "completed" }), "project_one", [
      sessionFor("session_old", "2026-11-23T07:00:00.000Z"),
    ]);
    expect(goal.sessionId).toBeUndefined();
    expect(goal.sessionIds).toEqual(["session_old"]);
  });
});

describe("actorIdOf", () => {
  it("reads a principal, an Agent's Session, an Agent named by a person, and no author", () => {
    expect(actorIdOf({ id: "actor_bot", kind: "bot" })).toBe("actor_bot");
    const via = { id: "actor_operator", kind: "person" } as const;
    expect(
      actorIdOf({ agent: "a", kind: "session", sessionId: "session_a", via }),
    ).toBe("session_a");
    expect(actorIdOf({ agent: "a", kind: "session", via })).toBe(
      "actor_operator",
    );
    expect(actorIdOf()).toBe("");
  });
});

describe("withThread", () => {
  it("takes the description from the text, the result, and each reply as an activity line", () => {
    const task = {
      ...boardTaskOf({ state: "completed" }),
      result: "Published.",
      text: "Ship the release notes\n\nCover the 1.8 changes.",
    };
    const goal = withThread(goalOf(boardTaskOf(), "project_one"), {
      messages: [
        boardMessageOf(),
        boardMessageOf({
          createdAt: "2026-11-23T09:00:00.000Z",
          id: "message_reply",
          text: "Draft is up.",
        }),
      ],
      task,
    });
    expect(goal.description).toBe("Cover the 1.8 changes.");
    expect(goal.result).toBe("Published.");
    expect(goal.reason).toBeUndefined();
    expect(goal.activity.map(({ id, text }) => [id, text])).toEqual([
      ["task_one-created", "Created the goal"],
      ["message_reply", "Draft is up."],
    ]);
  });
});

/** One Agent's Session: here a goal can point at this Session and no other. */
const DATA: PreviewData = {
  ...EMPTY_DATA,
  agentSessions: {
    agentOne: [
      {
        age: "1h",
        executor: "alpha",
        id: "session_one",
        result: "",
        status: "idle",
        statusLine: "Idle",
        title: "Release notes",
        when: "1h",
      },
    ],
  },
};

describe("goalBoardOf", () => {
  it("lists every Project board's tasks with the read time, and the thread on its own task", () => {
    const boards = [
      { projectId: "project_one", tasks: [boardTaskOf()], workspaceId: "w1" },
      {
        projectId: "project_two",
        tasks: [boardTaskOf({ id: "task_two", title: "Two" })],
        workspaceId: "w2",
      },
    ];
    const board = goalBoardOf(boards, {
      data: DATA,
      entries: [],
      readAt: Date.parse(FIXTURE_AT),
      thread: {
        messages: [],
        task: { ...boardTaskOf(), text: "Ship the release notes\nIn full." },
      },
    });
    expect(board.now).toBe(FIXTURE_AT);
    expect(
      board.goals.map(({ description, id, projectId }) => [
        id,
        projectId,
        description,
      ]),
    ).toEqual([
      ["task_one", "project_one", "In full."],
      ["task_two", "project_two", ""],
    ]);
    expect(Object.keys(board.sessions)).toEqual(["session_one"]);
    expect(taskOf(boards, "task_two")?.board.workspaceId).toBe("w2");
    expect(taskOf(boards, "task_none")).toBeUndefined();
  });
});
