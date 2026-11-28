import { describe, expect, it } from "vitest";

import { MAX_GOAL_TITLE_LENGTH } from "../goals";

import { goalBoardMockOf } from "./goals";
import { rosterOf } from "./roster";
import { PREVIEW_DATA } from "./workspace";

describe("goalBoardMockOf", () => {
  const board = goalBoardMockOf();
  const principalIds = new Set(
    rosterOf("maia-labs").principals.map(({ id }) => id),
  );
  const projectIds = new Set(PREVIEW_DATA.projects.map(({ id }) => id));
  const goalIds = new Set(board.goals.map(({ id }) => id));

  it("points every goal at principals, Projects, Sessions and goals that exist", () => {
    const dangling = board.goals.flatMap((goal) => [
      ...[
        ...(goal.assigneeId === undefined ? [] : [goal.assigneeId]),
        ...goal.reviewerIds,
        ...goal.watcherIds,
        ...goal.activity.flatMap(({ actorId, onBehalfOfId }) =>
          onBehalfOfId === undefined ? [actorId] : [actorId, onBehalfOfId],
        ),
      ]
        .filter((id) => !principalIds.has(id))
        .map((id) => `${goal.id} principal ${id}`),
      ...(goal.projectId === undefined || projectIds.has(goal.projectId)
        ? []
        : [`${goal.id} project ${goal.projectId}`]),
      ...goal.sessionIds
        .filter((id) => board.sessions[id] === undefined)
        .map((id) => `${goal.id} session ${id}`),
      ...goal.needs
        .filter((id) => !goalIds.has(id))
        .map((id) => `${goal.id} needs ${id}`),
    ]);
    expect(dangling).toEqual([]);
  });

  it("keeps the protocol's rules: unique ids, bounded titles, a claim exactly on claimed goals", () => {
    expect(goalIds.size).toBe(board.goals.length);
    const broken = board.goals.filter(
      (goal) =>
        goal.title.length > MAX_GOAL_TITLE_LENGTH ||
        (goal.sessionId !== undefined) !== (goal.state === "claimed") ||
        (goal.result !== undefined && goal.state !== "completed") ||
        (goal.reason !== undefined && goal.state !== "failed"),
    );
    expect(broken.map(({ id }) => id)).toEqual([]);
  });
});
