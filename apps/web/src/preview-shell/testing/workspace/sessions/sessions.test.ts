import { describe, expect, it } from "vitest";

import { MACHINES, placed } from "./machines";
import { LABS_LOOSE, LABS_PROJECTS } from "./projects";
import { asking, row } from "./rows";

const sessionsOf = () => [
  ...LABS_PROJECTS.flatMap(({ sessions }) => sessions),
  ...LABS_LOOSE,
];

describe("the sample Sessions (test data)", () => {
  it("runs a plain row on the sample machine of its executor", () => {
    expect(row(["s1", "A task", "idle", "5m", "beta"]).machine?.id).toBe(
      "cloud-sandbox",
    );
  });

  it("places a bare row on its executor's machine and keeps one it names", () => {
    const bare = sessionsOf().find(({ id }) => id === "pantry-barcode");
    const lab = MACHINES.find(({ id }) => id === "lab-mini");
    expect(bare === undefined ? undefined : placed(bare).machine?.id).toBe(
      "cloud-sandbox",
    );
    expect(
      bare === undefined || lab === undefined
        ? undefined
        : placed({ ...bare, machine: lab }).machine?.id,
    ).toBe("lab-mini");
  });

  it("gives every sample Session an id that no other Session shares", () => {
    const ids = sessionsOf().map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("carries the question on the row it is asked of", () => {
    expect(
      asking(row(["s2", "A task", "needs-you", "1m"]), "Which?"),
    ).toMatchObject({ question: "Which?", status: "needs-you" });
  });
});
