import { describe, expect, it } from "vitest";

import {
  type FitField,
  type FitFrame,
  fitHeightOf,
  type FitWindow,
  followFit,
  isField,
} from "./fit";

/** A visual viewport the test resizes, scrolls and zooms. */
class FakeVisual extends EventTarget {
  height: number;
  scale = 1;

  constructor(height: number) {
    super();
    this.height = height;
  }
}

/** A focused element, and whether it sits in the frame. */
type FakeField = FitField & { readonly inFrame: boolean };

const field = (
  tagName: string,
  { inFrame = true, type }: { inFrame?: boolean; type?: string } = {},
): FakeField => ({
  getBoundingClientRect: () => ({ bottom: 0 }),
  inFrame,
  tagName,
  ...(type === undefined ? {} : { type }),
});

/** What has the focus when no field has it. */
const BODY = field("BODY");

/** A frame the fit sizes through its inline style. */
type FakeFrame = FitFrame<FakeField> & {
  readonly styles: Map<string, string>;
};

/**
 * A window with `layoutHeight` px of layout, its document at `scrollY`, and
 * a frame whose fixed rows (a header and a composer) need `rows` px. A
 * `bare` window has no visual viewport.
 */
class FakeWindow extends EventTarget {
  active: FakeField = BODY;
  readonly document: FitWindow<FakeField>["document"];
  readonly frame: FakeFrame;
  readonly layoutHeight: number;
  rows = 200;
  readonly scrolls: (readonly [number, number])[] = [];
  scrollX = 0;
  scrollY = 0;
  readonly visual: FakeVisual;
  readonly visualViewport?: FakeVisual;

  constructor(visual: FakeVisual, { bare = false, layoutHeight = 778 } = {}) {
    super();
    this.visual = visual;
    if (!bare) this.visualViewport = visual;
    this.layoutHeight = layoutHeight;
    const active = () => this.active;
    this.document = {
      get activeElement() {
        return active();
      },
      documentElement: { clientHeight: layoutHeight },
    };
    const styles = new Map<string, string>();
    this.frame = {
      contains: (other) => other.inFrame,
      getBoundingClientRect: () => ({
        bottom:
          Number.parseFloat(styles.get("height") ?? String(layoutHeight)) -
          this.scrollY,
      }),
      style: {
        removeProperty: (name) => {
          styles.delete(name);
          return "";
        },
        setProperty: (name, value) => {
          styles.set(name, value ?? "");
        },
      },
      styles,
    };
  }

  /** The frame's inline height. */
  get held() {
    return this.frame.styles.get("height");
  }

  /**
   * Focuses `focused`. A field in the frame sits at the frame's bottom, or
   * below it when the frame is shorter than its rows.
   */
  focus(focused: FakeField) {
    this.active = {
      ...focused,
      getBoundingClientRect: () => ({
        bottom:
          Math.max(
            this.frame.getBoundingClientRect().bottom + this.scrollY,
            this.rows,
          ) - this.scrollY,
      }),
    };
  }

  scrollTo(x: number, y: number) {
    this.scrolls.push([x, y]);
    this.scrollX = x;
    this.scrollY = y;
  }
}

/** Opens a keyboard: the visual viewport shrinks and the browser scrolls the page up. */
const openKeyboard = (view: FakeWindow, height = 409) => {
  view.visual.height = height;
  view.scrollY = view.layoutHeight - height;
  view.visual.dispatchEvent(new Event("resize"));
};

const follow = (layoutHeight = 778) => {
  const visual = new FakeVisual(layoutHeight);
  const view = new FakeWindow(visual, { layoutHeight });
  return { stop: followFit(view, view.frame), view, visual };
};

/** The height an iPhone-sized window holds at `scale`, while it showed whole unzoomed. */
const unzoomed = (height: number, scale = 1) =>
  fitHeightOf({ height, layoutHeight: 778, scale, zoom: 1 });

describe("fitHeightOf", () => {
  it("holds the visible height, rounded, while a keyboard covers an unzoomed window", () => {
    expect(unzoomed(409.5)).toBe(410);
    expect(unzoomed(409.4)).toBe(409);
  });

  it("keeps the CSS height when the whole window shows, down to a 1 px gap", () => {
    expect([900, 778, 777.5, 777].map((height) => unzoomed(height))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(unzoomed(776.9)).toBe(777);
  });

  it("holds within 0.01 above the window's zoom, and below it", () => {
    expect(
      [0.995, 1.005, 1.01, 0.8].map((scale) => unzoomed(409, scale)),
    ).toEqual([409, 409, 409, 409]);
  });

  it("keeps the CSS height under a pinch zoom past the window's own", () => {
    expect(unzoomed(389, 2)).toBeUndefined();
    expect(unzoomed(409, 1.02)).toBeUndefined();
    expect(
      fitHeightOf({ height: 409, layoutHeight: 778, scale: 1.5, zoom: 1.5 }),
    ).toBe(409);
  });
});

describe("isField", () => {
  it("takes text in a text area, an editable element, a frame and a text input", () => {
    expect(isField(field("TEXTAREA"))).toBe(true);
    expect(isField(field("IFRAME"))).toBe(true);
    expect(isField(field("INPUT"))).toBe(true);
    expect(isField(field("INPUT", { type: "search" }))).toBe(true);
    expect(isField({ ...field("DIV"), isContentEditable: true })).toBe(true);
  });

  it("raises no keyboard for a button, a checkbox or a plain element", () => {
    expect(isField(field("BUTTON"))).toBe(false);
    expect(isField(BODY)).toBe(false);
    expect(isField(field("INPUT", { type: "checkbox" }))).toBe(false);
    expect(isField(field("INPUT", { type: "submit" }))).toBe(false);
  });

  it("looks inside a shadow root for the element with the focus", () => {
    expect(
      isField({
        ...field("MAIA-EDITOR"),
        shadowRoot: { activeElement: field("TEXTAREA") },
      }),
    ).toBe(true);
  });
});

describe("followFit", () => {
  it("does nothing in a browser with no visual viewport", () => {
    const view = new FakeWindow(new FakeVisual(778), { bare: true });
    view.focus(field("TEXTAREA"));
    view.scrollY = 369;
    const stop = followFit(view, view.frame);
    view.dispatchEvent(new Event("scroll"));
    stop();
    expect(view.held).toBeUndefined();
    expect(view.scrolls).toEqual([]);
  });

  it("holds the visible height and scrolls back to the top while a field has the focus", () => {
    const { stop, view, visual } = follow();
    view.focus(field("TEXTAREA"));
    openKeyboard(view);
    expect(view.held).toBe("409px");
    expect(view.scrolls).toEqual([[0, 0]]);
    visual.dispatchEvent(new Event("scroll"));
    expect(view.scrolls).toEqual([[0, 0]]);
    // The field loses the focus, then the keyboard closes.
    view.focus(BODY);
    visual.dispatchEvent(new Event("resize"));
    expect(view.held).toBeUndefined();
    visual.height = 778;
    visual.dispatchEvent(new Event("resize"));
    expect(view.held).toBeUndefined();
    stop();
  });

  it("holds nothing while no field has the focus, or the field sits outside the frame", () => {
    const { stop, view } = follow();
    view.focus(field("BUTTON"));
    openKeyboard(view);
    expect(view.held).toBeUndefined();
    view.focus(field("INPUT", { inFrame: false }));
    openKeyboard(view);
    expect(view.held).toBeUndefined();
    expect(view.scrolls).toEqual([]);
    stop();
  });

  it("keeps the CSS height and the browser's scroll when the held frame would cut the field off", () => {
    // A landscape phone: 150 px show above the keyboard, and the frame's rows need 200.
    const { stop, view } = follow(402);
    view.focus(field("TEXTAREA"));
    openKeyboard(view, 150);
    expect(view.held).toBeUndefined();
    expect(view.scrolls).toEqual([]);
    // Rows that fit: the frame holds.
    view.rows = 120;
    openKeyboard(view, 150);
    expect(view.held).toBe("150px");
    expect(view.scrolls).toEqual([[0, 0]]);
    stop();
  });

  it("follows a window scroll while it holds a height, and only then", () => {
    const { stop, view } = follow();
    view.focus(field("TEXTAREA"));
    view.scrollY = 50;
    view.dispatchEvent(new Event("scroll"));
    expect(view.scrolls).toEqual([]);
    openKeyboard(view);
    expect(view.scrolls).toEqual([[0, 0]]);
    // The document scrolls with no visual viewport event.
    view.scrollY = 120;
    view.dispatchEvent(new Event("scroll"));
    expect(view.scrolls).toEqual([
      [0, 0],
      [0, 0],
    ]);
    stop();
  });

  it("holds at once when it starts while a keyboard is up", () => {
    const visual = new FakeVisual(778);
    const view = new FakeWindow(visual);
    view.focus(field("TEXTAREA"));
    visual.height = 409;
    view.scrollY = 369;
    const stop = followFit(view, view.frame);
    expect(view.held).toBe("409px");
    expect(view.scrolls).toEqual([[0, 0]]);
    stop();
  });

  it("keeps the frame's height under a pinch zoom past the window's own", () => {
    const { stop, view, visual } = follow();
    view.focus(field("TEXTAREA"));
    visual.height = 389;
    visual.scale = 2;
    view.scrollY = 120;
    visual.dispatchEvent(new Event("resize"));
    expect(view.held).toBeUndefined();
    expect(view.scrolls).toEqual([]);
    stop();
  });

  it("stops every listener and gives the frame its CSS height back", () => {
    const { stop, view, visual } = follow();
    view.focus(field("TEXTAREA"));
    openKeyboard(view);
    expect(view.held).toBe("409px");
    stop();
    expect(view.held).toBeUndefined();
    view.scrollY = 369;
    visual.dispatchEvent(new Event("resize"));
    visual.dispatchEvent(new Event("scroll"));
    view.dispatchEvent(new Event("scroll"));
    expect(view.held).toBeUndefined();
    expect(view.scrolls).toEqual([[0, 0]]);
  });
});
