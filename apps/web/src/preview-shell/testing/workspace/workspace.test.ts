import { describe, expect, it } from "vitest";

import type { PreviewData } from "../..";

import { PERSONAL_DATA, PREVIEW_DATA } from "./workspace";

/** Every Session row a sample Workspace holds: Project, loose and Agent Sessions. */
const sessionsOf = (data: PreviewData) => [
  ...data.projects.flatMap(({ sessions }) => sessions),
  ...(data.looseSessions ?? []),
  ...Object.values(data.agentSessions ?? {}).flat(),
];

describe("the sample Workspaces (test data)", () => {
  it("places every sample Session on a machine with an executor", () => {
    const unplaced = [PREVIEW_DATA, PERSONAL_DATA]
      .flatMap(sessionsOf)
      .filter(
        ({ executorId, machine }) =>
          executorId === undefined || machine === undefined,
      )
      .map(({ id }) => id);
    expect(unplaced).toEqual([]);
  });

  it("keeps the Personal Workspace's own Projects", () => {
    expect(PERSONAL_DATA.projects.map(({ id }) => id)).toEqual(["website"]);
  });
});
