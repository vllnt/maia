import { describe, expect, it } from "vitest";

import {
  COLUMN_PANES,
  decodeLayout,
  encodeLayout,
  frameModeOf,
  frontSheetOf,
  isCollapsed,
  layoutKeyOf,
  PANE_LIMITS,
  panelPropsOf,
  pinnedLayoutOf,
  pinnedPxOf,
  restoreLayout,
  rowPanesOf,
  syncStepOf,
} from "./layout";

const DESKTOP = rowPanesOf("desktop");
const stored = (layout: Record<string, number>) => encodeLayout(layout);
const pxOf = (percent: number | undefined, groupPx: number) =>
  Math.round(((percent ?? 0) / 100) * groupPx);

describe("frameModeOf", () => {
  it.each([
    [390, "mobile"],
    [767, "mobile"],
    [768, "tablet"],
    [1024, "tablet"],
    [1099, "tablet"],
    [1100, "desktop"],
    [1440, "desktop"],
  ] as const)("gives %d px the %s frame", (width, mode) => {
    expect(frameModeOf(width)).toBe(mode);
  });
});

const sheets = (panel: boolean, bottom: boolean) => ({ bottom, panel });

describe("frontSheetOf", () => {
  it("shows the sheet opened last when both docks are open", () => {
    expect(frontSheetOf(sheets(true, false), sheets(true, true), "panel")).toBe(
      "bottom",
    );
    expect(
      frontSheetOf(sheets(false, true), sheets(true, true), "bottom"),
    ).toBe("panel");
  });

  it("keeps the front sheet while nothing opens", () => {
    expect(frontSheetOf(sheets(true, true), sheets(true, true), "panel")).toBe(
      "panel",
    );
  });

  it("shows the other sheet once the front one closes, and none when both close", () => {
    expect(
      frontSheetOf(sheets(true, true), sheets(true, false), "bottom"),
    ).toBe("panel");
    expect(
      frontSheetOf(sheets(true, false), sheets(false, false), "panel"),
    ).toBeUndefined();
  });

  it("starts from whichever dock is open", () => {
    expect(
      frontSheetOf(sheets(false, false), sheets(false, false)),
    ).toBeUndefined();
    expect(frontSheetOf(sheets(false, true), sheets(false, true))).toBe(
      "bottom",
    );
  });
});

describe("rowPanesOf", () => {
  it("lists three panes on desktop, two on tablet and none on mobile", () => {
    expect(rowPanesOf("desktop")).toEqual(["rail", "centre", "panel"]);
    expect(rowPanesOf("tablet")).toEqual(["rail", "centre"]);
    expect(rowPanesOf("mobile")).toEqual([]);
    expect(COLUMN_PANES).toEqual(["chat", "bottom"]);
  });

  it("returns the same array each call, so an effect keyed on it runs once", () => {
    expect(rowPanesOf("desktop")).toBe(rowPanesOf("desktop"));
  });
});

describe("PANE_LIMITS", () => {
  it("keeps the reference rail and the researched dock sizes as the defaults", () => {
    expect(PANE_LIMITS.rail.defaultSize).toBe("264px");
    expect(PANE_LIMITS.panel.defaultSize).toBe("38%");
    expect(PANE_LIMITS.bottom.defaultSize).toBe("30%");
    expect(PANE_LIMITS.centre.defaultSize).toBeUndefined();
  });

  it("fits every minimum in the narrowest desktop and tablet windows", () => {
    const { centre, panel, rail } = PANE_LIMITS;
    expect(rail.minPx + centre.minPx + panel.minPx).toBeLessThanOrEqual(1100);
    expect(rail.minPx + centre.minPx).toBeLessThanOrEqual(768);
  });

  it("puts every minimum under its maximum", () => {
    Object.values(PANE_LIMITS).forEach(({ maxPx, minPx }) => {
      expect(minPx).toBeLessThan(maxPx);
    });
  });
});

describe("panelPropsOf", () => {
  it("passes pixel limits and the collapse drag to a side pane", () => {
    expect(panelPropsOf("rail")).toEqual({
      collapsedSize: 0,
      collapsedThreshold: 64,
      collapsible: true,
      defaultSize: "264px",
      id: "rail",
      maxSize: 400,
      minSize: 200,
    });
  });

  it("leaves the filler pane without a default, a maximum or a collapse", () => {
    expect(panelPropsOf("centre")).toEqual({
      collapsedSize: undefined,
      collapsedThreshold: undefined,
      collapsible: false,
      defaultSize: undefined,
      id: "centre",
      maxSize: undefined,
      minSize: 360,
    });
  });
});

describe("layoutKeyOf", () => {
  it("keeps one key per group", () => {
    expect(layoutKeyOf("desktop")).toBe("maia.preview.frame.desktop");
    expect(layoutKeyOf("column")).toBe("maia.preview.frame.column");
  });
});

describe("isCollapsed", () => {
  it("reads a pane under half a percent as collapsed", () => {
    expect(isCollapsed({ panel: 0 }, "panel")).toBe(true);
    expect(isCollapsed({ panel: 0.2 }, "panel")).toBe(true);
    expect(isCollapsed({ panel: 30 }, "panel")).toBe(false);
  });

  it("reads an unknown pane or layout as open", () => {
    expect(isCollapsed(undefined, "panel")).toBe(false);
    expect(isCollapsed({ rail: 0 }, "panel")).toBe(false);
  });
});

describe("encodeLayout and decodeLayout", () => {
  it("writes panes in name order with rounded sizes", () => {
    expect(
      encodeLayout({ centre: 40, panel: 39.876544, rail: 20.123456 }),
    ).toBe("centre=40;panel=39.877;rail=20.123");
  });

  it("reads a written layout back in pane order", () => {
    expect(decodeLayout("centre=40;panel=40;rail=20", DESKTOP)).toEqual([
      20, 40, 40,
    ]);
  });
});

describe("restoreLayout", () => {
  it("restores a remembered layout at the same width", () => {
    const layout = restoreLayout(
      stored({ centre: 40, panel: 40, rail: 20 }),
      DESKTOP,
      1440,
    );
    expect(layout).toEqual({ centre: 40, panel: 40, rail: 20 });
  });

  it.each([
    ["nothing stored", undefined],
    ["an empty string", ""],
    ["a broken pair", "centre=40;panel;rail=20"],
    ["a missing pane", "centre=60;rail=40"],
    ["an extra pane", "bottom=1;centre=39;panel=40;rail=20"],
    ["a word for a size", "centre=forty;panel=40;rail=20"],
    ["a negative size", "centre=90;panel=20;rail=-10"],
    ["a size over 100", "centre=0;panel=0;rail=100.5"],
    ["a total far from 100", "centre=40;panel=40;rail=40"],
  ] as const)("falls back to the defaults for %s", (_label, raw) => {
    expect(restoreLayout(raw, DESKTOP, 1440)).toBeUndefined();
  });

  it("clamps a side pane to its maximum and gives the rest to the centre", () => {
    const layout = restoreLayout(
      stored({ centre: 30, panel: 30, rail: 40 }),
      DESKTOP,
      1440,
    );
    expect(pxOf(layout?.rail, 1440)).toBe(400);
    expect(pxOf(layout?.centre, 1440)).toBe(608);
  });

  it("raises a side pane to its minimum at a smaller window", () => {
    const layout = restoreLayout(
      stored({ centre: 55, panel: 30, rail: 15 }),
      DESKTOP,
      1200,
    );
    expect(pxOf(layout?.rail, 1200)).toBe(200);
  });

  it("keeps a collapsed pane collapsed", () => {
    const layout = restoreLayout(
      stored({ centre: 80, panel: 0, rail: 20 }),
      DESKTOP,
      1440,
    );
    expect(layout?.panel).toBe(0);
    expect(isCollapsed(layout, "panel")).toBe(true);
  });

  it("takes space back from the panel first when the centre would be too narrow", () => {
    const layout = restoreLayout(
      stored({ centre: 20, panel: 50, rail: 30 }),
      DESKTOP,
      1100,
    );
    expect(pxOf(layout?.centre, 1100)).toBe(360);
    expect(pxOf(layout?.rail, 1100)).toBe(330);
    expect(pxOf(layout?.panel, 1100)).toBe(410);
  });

  it("gives up when even the minimums do not fit", () => {
    expect(
      restoreLayout(stored({ centre: 40, panel: 40, rail: 20 }), DESKTOP, 800),
    ).toBeUndefined();
  });

  it("sums to 100", () => {
    const layout = restoreLayout(
      stored({ centre: 37, panel: 45, rail: 18 }),
      DESKTOP,
      1300,
    );
    const total = Object.values(layout ?? {}).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(100, 1);
  });

  it("restores the centre column with the conversation as the filler", () => {
    const layout = restoreLayout(
      stored({ bottom: 40, chat: 60 }),
      COLUMN_PANES,
      800,
    );
    expect(layout).toEqual({ bottom: 40, chat: 60 });
  });

  it("rejects an empty group", () => {
    expect(
      restoreLayout(stored({ centre: 40, panel: 40, rail: 20 }), DESKTOP, 0),
    ).toBeUndefined();
  });
});

const both = (dock: boolean, pane: boolean) => ({ dock, pane });
/** The group has not reported a layout yet. */
const unreported = (dock: boolean) => ({ dock });

describe("syncStepOf", () => {
  it("does nothing while the dock and the pane agree", () => {
    expect(syncStepOf(undefined, both(true, true))).toBeUndefined();
    expect(syncStepOf(both(true, true), both(false, false))).toBeUndefined();
  });

  it("moves the pane when the dock changed", () => {
    expect(syncStepOf(both(true, true), both(false, true))).toBe(
      "collapse-pane",
    );
    expect(syncStepOf(both(false, false), both(true, false))).toBe(
      "expand-pane",
    );
  });

  it("moves the dock when a drag collapsed or reopened the pane", () => {
    expect(syncStepOf(both(true, true), both(true, false))).toBe("fold-dock");
    expect(syncStepOf(both(false, false), both(false, true))).toBe(
      "unfold-dock",
    );
  });

  it("waits until the group has reported its first layout", () => {
    expect(syncStepOf(undefined, unreported(true))).toBeUndefined();
    expect(syncStepOf(unreported(false), unreported(true))).toBeUndefined();
  });

  it("follows the dock when the group's first report disagrees, never folding a stored open dock", () => {
    // Reload with a stored open bottom dock: the group reports its default (folded) size first.
    expect(syncStepOf(unreported(true), both(true, false))).toBe("expand-pane");
    expect(syncStepOf(unreported(false), both(false, true))).toBe(
      "collapse-pane",
    );
  });

  it("follows the dock on the first render", () => {
    expect(syncStepOf(undefined, both(true, false))).toBe("expand-pane");
    expect(syncStepOf(undefined, both(false, true))).toBe("collapse-pane");
  });
});

describe("pinnedPxOf", () => {
  it("reads a kept width within the rail's limits", () => {
    expect(pinnedPxOf("300", "rail")).toBe(300);
    expect(pinnedPxOf("900", "rail")).toBe(PANE_LIMITS.rail.maxPx);
    expect(pinnedPxOf("12", "rail")).toBe(PANE_LIMITS.rail.minPx);
  });

  it("falls back to the default px when nothing readable is kept", () => {
    expect(pinnedPxOf(undefined, "rail")).toBe(264);
    expect(pinnedPxOf("", "rail")).toBe(264);
    expect(pinnedPxOf("wide", "rail")).toBe(264);
  });

  it("gives nothing for a pane whose default is a percentage", () => {
    expect(pinnedPxOf(undefined, "panel")).toBeUndefined();
  });
});

const TABLET = rowPanesOf("tablet");

/** The rail pinned at 300 px in a 1000 px tablet row. */
const pinnedAt300 = (layout: Record<string, number>) =>
  pinnedLayoutOf({ groupPx: 1000, id: "rail", ids: TABLET, layout, px: 300 });

describe("pinnedLayoutOf", () => {
  it("puts the rail back at its px when the right dock leaves, the centre taking the rest", () => {
    const layout = pinnedLayoutOf({
      groupPx: 1440,
      id: "rail",
      ids: DESKTOP,
      layout: { centre: 68, rail: 32 },
      px: 272,
    });
    expect(pxOf(layout?.rail, 1440)).toBe(272);
    expect(pxOf(layout?.centre, 1440)).toBe(1440 - 272);
  });

  it("leaves the right dock's share alone when it opens", () => {
    const layout = pinnedLayoutOf({
      groupPx: 1440,
      id: "rail",
      ids: DESKTOP,
      layout: { centre: 45, panel: 38, rail: 17 },
      px: 272,
    });
    expect(layout?.panel).toBe(38);
    expect(pxOf(layout?.rail, 1440)).toBe(272);
  });

  it("moves nothing when the rail already holds its width, sits collapsed or is absent", () => {
    expect(pinnedAt300({ centre: 70, rail: 30 })).toBeUndefined();
    expect(pinnedAt300({ centre: 100, rail: 0 })).toBeUndefined();
    expect(pinnedAt300({ centre: 100 })).toBeUndefined();
  });

  it("takes from the right panel first when the centre would fall under its floor", () => {
    const layout = pinnedLayoutOf({
      groupPx: 1150,
      id: "rail",
      ids: DESKTOP,
      layout: { centre: 39.043, panel: 38, rail: 22.957 },
      px: 380,
    });
    expect(pxOf(layout?.rail, 1150)).toBe(380);
    expect(pxOf(layout?.centre, 1150)).toBe(PANE_LIMITS.centre.minPx);
    expect(pxOf(layout?.panel, 1150)).toBe(1150 - 380 - 360);
  });

  it("narrows the rail itself only as far as the centre's floor needs", () => {
    const layout = pinnedLayoutOf({
      groupPx: 700,
      id: "rail",
      ids: TABLET,
      layout: { centre: 60, rail: 40 },
      px: 400,
    });
    expect(pxOf(layout?.rail, 700)).toBe(700 - PANE_LIMITS.centre.minPx);
    expect(pxOf(layout?.centre, 700)).toBe(PANE_LIMITS.centre.minPx);
  });

  it("moves nothing in a group too narrow for every floor", () => {
    expect(
      pinnedLayoutOf({
        groupPx: 500,
        id: "rail",
        ids: TABLET,
        layout: { centre: 52, rail: 48 },
        px: 300,
      }),
    ).toBeUndefined();
  });
});
