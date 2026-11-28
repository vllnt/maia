import { Result } from "effect";
import { describe, expect, it } from "vitest";

import {
  applyChanges,
  type Change,
  decodeProposal,
  describeChange,
} from "./changes";
import { type ClientConfig, DEFAULT_CONFIG, type Widget } from "./schema";

const widget: Widget = {
  data: { source: "sessions", status: ["running"] },
  id: "sessions-running",
  size: { desktop: "tile", phone: "line", tablet: "tile" },
  slot: "rail",
  title: "Running Sessions",
  view: { kind: "count" },
};

const after = (
  changes: readonly Change[],
  from: ClientConfig = DEFAULT_CONFIG,
): ClientConfig => {
  const applied = applyChanges(from, changes);
  if (Result.isFailure(applied)) throw new Error(applied.failure);
  return applied.success;
};

const refusalOf = (
  changes: readonly Change[],
  from: ClientConfig = DEFAULT_CONFIG,
): string | undefined => {
  const applied = applyChanges(from, changes);
  return Result.isFailure(applied) ? applied.failure : undefined;
};

describe("typed changes", () => {
  it("set the theme's tokens", () => {
    expect(
      after([
        { density: "compact", kind: "set-density" },
        { kind: "set-radius", radius: "square" },
        { font: "sans", kind: "set-font" },
        { hue: "blue", kind: "set-status-hue", status: "running" },
      ]).theme,
    ).toStrictEqual({
      density: "compact",
      font: "sans",
      radius: "square",
      status: { running: "blue" },
    });
  });

  it("drop a status hue that is set back to its default, so the document stays minimal", () => {
    const blue = after([
      { hue: "blue", kind: "set-status-hue", status: "running" },
    ]);
    expect(
      after([{ hue: "grey", kind: "set-status-hue", status: "running" }], blue),
    ).toStrictEqual(DEFAULT_CONFIG);
    expect(
      after([{ kind: "set-status-hue", status: "running" }], blue),
    ).toStrictEqual(DEFAULT_CONFIG);
  });

  it("move, hide and show the rail's rows, and size the rail", () => {
    const { rail } = after([
      { kind: "move-rail-section", section: "routines", to: 0 },
      { hidden: true, kind: "set-rail-section-hidden", section: "goals" },
      { hidden: true, kind: "set-rail-section-hidden", section: "goals" },
      { kind: "set-rail-width", width: 320 },
    ]).layout;
    expect(rail).toStrictEqual({
      hidden: ["goals"],
      sections: ["routines", "inbox", "goals", "agents"],
      width: 320,
    });
    expect(
      after(
        [
          { hidden: false, kind: "set-rail-section-hidden", section: "goals" },
          { kind: "set-rail-width" },
        ],
        { ...DEFAULT_CONFIG, layout: { rail } },
      ).layout.rail,
    ).toStrictEqual({
      hidden: [],
      sections: ["routines", "inbox", "goals", "agents"],
    });
  });

  it("add, change, move and remove a widget", () => {
    const added = after([{ kind: "add-widget", widget }]);
    expect(added.widgets).toStrictEqual([widget]);
    const changed = after(
      [
        {
          id: widget.id,
          kind: "update-widget",
          slot: "rail-foot",
          view: { kind: "list", max: 3 },
        },
      ],
      added,
    );
    expect(changed.widgets).toStrictEqual([
      { ...widget, slot: "rail-foot", view: { kind: "list", max: 3 } },
    ]);
    expect(
      after([{ id: widget.id, kind: "remove-widget" }], changed),
    ).toStrictEqual(DEFAULT_CONFIG);
  });

  it("reset to the default", () => {
    expect(
      after(
        [{ kind: "reset" }],
        after([
          { density: "compact", kind: "set-density" },
          { kind: "add-widget", widget },
        ]),
      ),
    ).toStrictEqual(DEFAULT_CONFIG);
  });

  it("refuse a change to a widget that is not there", () => {
    expect(
      refusalOf([{ id: "nope", kind: "update-widget", slot: "rail" }]),
    ).toBe('there is no widget named "nope"');
    expect(refusalOf([{ id: "nope", kind: "remove-widget" }])).toBe(
      'there is no widget named "nope"',
    );
  });

  it("refuse the whole list when the document it gives is unsound: all or nothing", () => {
    expect(
      refusalOf([
        { density: "compact", kind: "set-density" },
        { hue: "red", kind: "set-status-hue", status: "done" },
      ]),
    ).toBe('status "done" cannot share the hue of "failed" (red)');
    expect(
      refusalOf([
        { kind: "add-widget", widget },
        { kind: "add-widget", widget },
      ]),
    ).toBe('two widgets are named "sessions-running"');
  });

  it("accept a swap that is sound at the end though not in the middle", () => {
    expect(
      after([
        { hue: "violet", kind: "set-status-hue", status: "failed" },
        { hue: "red", kind: "set-status-hue", status: "done" },
      ]).theme.status,
    ).toStrictEqual({ done: "red", failed: "violet" });
  });

  it("read as one plain line each", () => {
    expect(
      [
        { density: "compact", kind: "set-density" } as const,
        { hue: "blue", kind: "set-status-hue", status: "running" } as const,
        { kind: "move-rail-section", section: "agents", to: 0 } as const,
        { kind: "add-widget", widget } as const,
        { kind: "reset" } as const,
      ].map(describeChange),
    ).toStrictEqual([
      "Density: compact",
      "Running: blue",
      "Move Agents first in the sidebar",
      'Add the "Running Sessions" widget to the sidebar',
      "Back to the default interface",
    ]);
  });
});

describe("a proposal from a model", () => {
  it("decodes when every change is one the app knows", () => {
    const proposal = {
      changes: [{ density: "compact", kind: "set-density" }],
      summary: "Denser rows",
    };
    expect(decodeProposal(proposal)).toStrictEqual(Result.succeed(proposal));
  });

  it.each([
    ["no change at all", { changes: [], summary: "nothing" }],
    [
      "a change the app does not know",
      {
        changes: [{ css: "*{display:none}", kind: "inject-css" }],
        summary: "x",
      },
    ],
    [
      "a known change with an extra field",
      {
        changes: [{ density: "compact", kind: "set-density", script: "x" }],
        summary: "x",
      },
    ],
    [
      "one unknown change among sound ones",
      {
        changes: [
          { density: "compact", kind: "set-density" },
          { command: "rm -rf", kind: "run" },
        ],
        summary: "x",
      },
    ],
    [
      "a patch over a path instead of a typed change",
      {
        changes: [{ op: "replace", path: "/theme/density", value: "compact" }],
        summary: "x",
      },
    ],
    ["text instead of a proposal", "make it denser"],
    [
      "more changes than one proposal may carry",
      {
        changes: Array.from({ length: 21 }, () => ({
          density: "compact",
          kind: "set-density",
        })),
        summary: "x",
      },
    ],
  ])("is refused whole: %s", (_name, answer) => {
    expect(Result.isFailure(decodeProposal(answer))).toBe(true);
  });
});
