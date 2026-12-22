import { describe, expect, it } from "vitest";

import { PREVIEW_DATA } from "../workspace";

import { routinesMockOf } from "./routines";

describe("routinesMockOf", () => {
  const board = routinesMockOf();
  const agentIds = new Set([
    ...(PREVIEW_DATA.agents ?? []).map(({ id }) => id),
    ...(PREVIEW_DATA.assistant === undefined
      ? []
      : [PREVIEW_DATA.assistant.id]),
  ]);
  const projectIds = new Set(PREVIEW_DATA.projects.map(({ id }) => id));
  const routineIds = new Set(board.routines.map(({ id }) => id));

  it("points Routines and runs at Agents, Projects and Routines that exist", () => {
    const dangling = [
      ...board.routines.flatMap((routine) => [
        ...(routine.agentId === undefined || agentIds.has(routine.agentId)
          ? []
          : [`${routine.id} agent ${routine.agentId}`]),
        ...(routine.projectId === undefined || projectIds.has(routine.projectId)
          ? []
          : [`${routine.id} project ${routine.projectId}`]),
      ]),
      ...board.runs
        .filter((run) => !routineIds.has(run.routineId))
        .map((run) => `${run.id} routine ${run.routineId}`),
    ];
    expect(dangling).toEqual([]);
  });

  it("keeps the protocol's shapes: a time zone on cron, a next run on active Routines alone", () => {
    const broken = board.routines.filter(
      (routine) =>
        (routine.schedule.kind === "cron" &&
          routine.schedule.timezone === "") ||
        (routine.state !== "active" && routine.nextRunAt !== undefined),
    );
    expect(broken.map(({ id }) => id)).toEqual([]);
  });

  it("lists runs newest first", () => {
    const starts = board.runs.map(({ startedAt }) => Date.parse(startedAt));
    expect(starts).toEqual(starts.toSorted((a, b) => b - a));
  });
});
