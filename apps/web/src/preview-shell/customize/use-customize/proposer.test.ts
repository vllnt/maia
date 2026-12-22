import { Effect, Exit, Result } from "effect";
import { describe, expect, it } from "vitest";

import {
  applyChanges,
  type ClientConfig,
  decodeProposal,
  DEFAULT_CONFIG,
} from "../document";

import { changesFor, phraseBookProposer } from "./proposer";

const after = (request: string, from: ClientConfig = DEFAULT_CONFIG) => {
  const applied = applyChanges(from, changesFor(request, from));
  if (Result.isFailure(applied)) throw new Error(applied.failure);
  return applied.success;
};

describe("the phrase-book proposer", () => {
  it('reads "make the sidebar denser" as compact rows', () => {
    expect(changesFor("Make the sidebar denser", DEFAULT_CONFIG)).toStrictEqual(
      [{ density: "compact", kind: "set-density" }],
    );
  });

  it('reads "blue accent for running Sessions" as a status colour, not a widget', () => {
    expect(
      changesFor("blue accent for running Sessions", DEFAULT_CONFIG),
    ).toStrictEqual([
      { hue: "blue", kind: "set-status-hue", status: "running" },
    ]);
  });

  it('reads "add a panel that lists my failing Sessions" as a list widget of failed Sessions', () => {
    expect(
      after("add a panel that lists my failing Sessions").widgets,
    ).toStrictEqual([
      {
        data: { source: "sessions", status: ["failed"] },
        id: "sessions-failed",
        size: { desktop: "tile", phone: "line", tablet: "tile" },
        slot: "rail",
        title: "Failed Sessions",
        view: { kind: "list", max: 5 },
      },
    ]);
  });

  it("adds a running Sessions tile, then edits the same widget when asked again", () => {
    const added = after("add a running sessions tile");
    expect(
      added.widgets.map(({ id, slot, view }) => [id, slot, view]),
    ).toStrictEqual([["sessions-running", "rail", { kind: "count" }]]);
    const moved = after("move the running sessions tile to the bottom", added);
    expect(moved.widgets[0]?.slot).toBe("rail-foot");
    const listed = after("show the running sessions widget as a list", moved);
    expect(listed.widgets[0]?.view).toStrictEqual({ kind: "list", max: 5 });
    expect(
      after("remove the running sessions widget", listed).widgets,
    ).toStrictEqual([]);
  });

  it("takes several asks in one request", () => {
    expect(
      after("compact, round corners, sans font and hide routines").theme,
    ).toStrictEqual({
      density: "compact",
      font: "sans",
      radius: "round",
      status: {},
    });
    expect(
      after("compact, round corners, sans font and hide routines").layout.rail
        .hidden,
    ).toStrictEqual(["routines"]);
  });

  it('reads "tasks" as the Tasks row the rail keeps as goals', () => {
    expect(after("hide tasks").layout.rail.hidden).toStrictEqual(["goals"]);
    expect(after("move tasks below inbox").layout.rail.sections).toStrictEqual([
      "inbox",
      "goals",
      "agents",
      "routines",
    ]);
  });

  it("moves a rail row first, last, or next to another", () => {
    expect(after("put agents first").layout.rail.sections).toStrictEqual([
      "agents",
      "inbox",
      "goals",
      "routines",
    ]);
    expect(after("move inbox below goals").layout.rail.sections).toStrictEqual([
      "goals",
      "inbox",
      "agents",
      "routines",
    ]);
  });

  it("widens and narrows the sidebar inside the pane's limits", () => {
    expect(after("make the sidebar wider").layout.rail.width).toBe(304);
    expect(
      after("narrower sidebar", {
        ...DEFAULT_CONFIG,
        layout: {
          rail: { ...DEFAULT_CONFIG.layout.rail, width: 210 },
        },
      }).layout.rail.width,
    ).toBe(200);
  });

  it("resets on request", () => {
    expect(changesFor("reset everything", DEFAULT_CONFIG)).toStrictEqual([
      { kind: "reset" },
    ]);
  });

  it("answers with a proposal the same schema accepts as any model's", () => {
    const answer = Effect.runSync(
      phraseBookProposer.propose("make it compact", DEFAULT_CONFIG),
    );
    expect(Result.isSuccess(decodeProposal(answer))).toBe(true);
  });

  it("fails, and proposes nothing, for a request outside what the changes can say", () => {
    const exit = Effect.runSyncExit(
      phraseBookProposer.propose("delete my Project", DEFAULT_CONFIG),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(
      changesFor("run rm -rf in the terminal", DEFAULT_CONFIG),
    ).toStrictEqual([]);
  });
});
