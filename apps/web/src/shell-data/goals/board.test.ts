import { describe, expect, it } from "vitest";

import { EMPTY_DATA, type PreviewData } from "../../preview-shell";
import { goalTextOf } from "../../preview-shell/goals";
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
  it("maps a task to its Project's view, with the protocol's priority, revision and claim binding", () => {
    const goal = goalOf(
      boardTaskOf({
        claim: {
          ...claimOf({ id: "actor_operator", kind: "person" }),
          binding: "session",
        },
        personAssignee: "actor_local_user",
        priority: "urgent",
        revision: "7",
        state: "in_review",
      }),
      "project_one",
    );
    expect(goal).toMatchObject({
      assigneeId: "actor_local_user",
      claimBinding: "session",
      priority: "urgent",
      revision: "7",
      state: "in_review",
    });
  });

  it("maps a waiting task to a task of its Project, with the protocol's fields", () => {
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
          text: "Created the task",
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
      revision: "1",
      sessionIds: [],
      state: "waiting",
      textLoaded: false,
      title: "Ship the release notes",
      updatedAt: FIXTURE_AT,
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
    expect(
      actorIdOf({ kind: "external", login: "octo-dev", provider: "github" }),
    ).toBe("@octo-dev");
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
      activity: [],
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
    expect(goal.textLoaded).toBe(true);
    expect(goal.result).toBe("Published.");
    expect(goal.reason).toBeUndefined();
    expect(goal.activity.map(({ id, text }) => [id, text])).toEqual([
      ["task_one-created", "Created the task"],
      ["message_reply", "Draft is up."],
    ]);
  });

  it("shows the Node's activity log, with the fields an update changed, in time order among the replies", () => {
    const operator = { id: "actor_operator", kind: "person" } as const;
    const goal = withThread(goalOf(boardTaskOf(), "project_one"), {
      activity: [
        {
          actor: operator,
          at: FIXTURE_AT,
          kind: "created",
          origin: "maia",
          revision: "1",
        },
        {
          actor: operator,
          at: "2026-11-23T10:00:00.000Z",
          fields: ["priority", "text"],
          kind: "updated",
          origin: "maia",
          revision: "2",
        },
      ],
      messages: [
        boardMessageOf({
          createdAt: "2026-11-23T09:00:00.000Z",
          id: "message_reply",
          text: "Draft is up.",
        }),
      ],
      task: { ...boardTaskOf(), text: "Ship the release notes" },
    });
    expect(goal.activity.map(({ actorId, text }) => [actorId, text])).toEqual([
      ["actor_operator", "Created the task"],
      ["actor_operator", "Draft is up."],
      ["actor_operator", "Updated the task: priority, text"],
    ]);
  });

  it("leaves a newer task's text unloaded when the read is of an older revision", () => {
    const summary = goalOf(boardTaskOf({ revision: "3" }), "project_one");
    const goal = withThread(summary, {
      activity: [],
      messages: [],
      task: { ...boardTaskOf({ revision: "2" }), text: "Old\n\nOld body." },
    });
    // Old text under the newer revision would pass the compare-and-set.
    expect(goal).toBe(summary);
    expect(goal.textLoaded).toBe(false);
  });

  it("keeps the exact text when its first line runs past the 120-character title", () => {
    const first = `Reconcile the ledger export ${"with every regional total ".repeat(5).trim()}`;
    const text = `${first}\n\nKeep the whole first line.`;
    expect(first.length).toBeGreaterThan(120);
    const goal = withThread(
      goalOf(boardTaskOf({ title: first.slice(0, 120) }), "project_one"),
      { activity: [], messages: [], task: { ...boardTaskOf(), text } },
    );
    // The editor and Reload open from this text: an edit of the body must
    // not save the title's cut first line.
    expect(goalTextOf(goal)).toBe(text);
    expect(goal.description).toBe("Keep the whole first line.");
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
        activity: [],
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
