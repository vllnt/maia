import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { routinesMockOf } from "../../testing/settings-access";
import { PREVIEW_DATA } from "../../testing/workspace";
import { misplacedProjectOf } from "../model";

import { RoutineDetail, RoutineReaderProvider } from "./detail";

const BOARD = routinesMockOf();
const PROJECTS = PREVIEW_DATA.projects.map(({ id, name }) => ({ id, name }));

/** The Node's answer for one of the board's Routines, as `routine.show` reads it. */
const shownAt = (routineId: string, addressProjectId?: string) => {
  const routine = BOARD.routines.find(({ id }) => id === routineId);
  if (routine === undefined) throw new Error(`No ${routineId} on the board.`);
  return renderToStaticMarkup(
    <RoutineReaderProvider
      reader={() => ({
        board: { ...BOARD, routines: [routine] },
        status: "ready",
      })}
    >
      <RoutineDetail
        agents={PREVIEW_DATA.agents ?? []}
        missing={<p>Not found</p>}
        projects={PROJECTS}
        receipt="Created. Receipt receipt_one."
        renderElsewhere={(home) => <p>{`Moving to ${home}`}</p>}
        routineId={routineId}
        {...(addressProjectId === undefined
          ? {}
          : { projectId: addressProjectId })}
      />
    </RoutineReaderProvider>,
  );
};

describe("a Routine opened under a Project", () => {
  it("moves to its own Project's address when the address names another Project", () => {
    // routine-nightly belongs to pantry; the address names another Project.
    expect(shownAt("routine-nightly", "elsewhere")).toBe(
      "<p>Moving to pantry</p>",
    );
  });

  it("shows the Routine, and the create's receipt, under its own Project and at the Workspace's level", () => {
    const own = shownAt("routine-nightly", "pantry");
    expect(own).toContain("Nightly build check");
    expect(own).toContain("Created. Receipt receipt_one.");
    expect(shownAt("routine-nightly")).toContain("Nightly build check");
  });

  it("names the real Project only when the address names a different one", () => {
    expect(misplacedProjectOf({ projectId: "pantry" }, "web")).toBe("pantry");
    expect(
      misplacedProjectOf({ projectId: "pantry" }, "pantry"),
    ).toBeUndefined();
    expect(misplacedProjectOf({ projectId: "pantry" })).toBeUndefined();
  });
});
