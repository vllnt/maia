import { describe, expect, it } from "vitest";

import { composeScreens, type ScreenEntry } from "./entry.js";

const entry = (id: string, label = id): ScreenEntry => ({
  id,
  label,
  screen: () => id,
});

describe("the screens of the feature areas", () => {
  it("lists the entries of each area in the order of the areas", () => {
    const screens = composeScreens([
      [entry("agents"), entry("routines")],
      [entry("sessions")],
    ]);
    expect(screens.map(({ id }) => id)).toEqual([
      "agents",
      "routines",
      "sessions",
    ]);
  });

  it("lets a later area replace an entry by id and keep its place", () => {
    const replacement = entry("agents", "Agents and Sessions");
    const screens = composeScreens([
      [entry("agents"), entry("routines")],
      [replacement],
    ]);
    expect(screens.map(({ id }) => id)).toEqual(["agents", "routines"]);
    expect(screens[0]).toBe(replacement);
  });

  it("holds no entry for an area without screens", () => {
    expect(composeScreens([[], []])).toEqual([]);
  });
});
