import { describe, expect, it } from "vitest";

import { inboxMockOf } from "../../testing/inbox";
import { PREVIEW_DATA } from "../../testing/workspace";

import { crumbsOf, targetOf } from "./where";

describe("crumbsOf", () => {
  it("names Workspace, Project and Session of a Session item", () => {
    expect(
      crumbsOf(
        {
          projectId: "sample-app",
          sessionId: "sample-app-config",
          workspaceId: "maia-labs",
        },
        PREVIEW_DATA,
      ).map(({ label }) => label),
    ).toEqual(["Maia Labs", "Sample app", "Audit the subscription config"]);
  });

  it("opens the deepest crumb, a task for an assignment", () => {
    expect(targetOf({ goalId: "g-launch", workspaceId: "maia-labs" })).toBe(
      "/preview/w/maia-labs/tasks/g-launch",
    );
  });

  it("resolves every sample item to a real row", () => {
    const places = [
      ...inboxMockOf("maia-labs"),
      ...inboxMockOf("personal"),
    ].map(({ place }) => place);
    const depth = (place: (typeof places)[number]) =>
      1 +
      (place.projectId === undefined ? 0 : 1) +
      (place.sessionId === undefined ? 0 : 1) +
      (place.goalId === undefined ? 0 : 1);
    expect(places.map((place) => crumbsOf(place).length)).toEqual(
      places.map(depth),
    );
  });
});
