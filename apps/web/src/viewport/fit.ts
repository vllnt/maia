/**
 * Keeps a full-window frame inside what the screen shows while an on-screen
 * keyboard is open. The keyboard shrinks the visual viewport and leaves the
 * layout alone: `100dvh` keeps its value, and the browser scrolls the whole
 * document up to bring the focused field into view, which pushes the
 * frame's header off the screen (WebKit ignores `interactive-widget`). A
 * frame that holds the visible height, with the document scrolled back to
 * the top, keeps its header in place and its composer right above the
 * keyboard. A desktop window, and a page with no keyboard open, keep their
 * CSS height.
 *
 * The keyboard test follows `@ui-sdk/core`'s `trackKeyboard`, which the
 * package does not export: a field that takes text has the focus, and the
 * visible area is shorter than the layout at the zoom the window had while
 * it showed whole.
 */

/** Input types that take no text, so focusing one raises no keyboard. */
const KEYBOARDLESS = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** The parts of the focused element the fit reads. */
export type FitField = {
  readonly getBoundingClientRect: () => { readonly bottom: number };
  readonly isContentEditable?: boolean;
  readonly shadowRoot?: null | { readonly activeElement: FitField | null };
  readonly tagName: string;
  readonly type?: string;
};

/** The parts of the frame the fit reads and sizes. */
export type FitFrame<TField extends FitField> = {
  readonly contains: (other: TField) => boolean;
  readonly getBoundingClientRect: () => { readonly bottom: number };
  readonly style: Pick<CSSStyleDeclaration, "removeProperty" | "setProperty">;
};

/** The parts of `window` the fit reads and moves. */
export type FitWindow<TField extends FitField> = Pick<
  Window,
  "addEventListener" | "removeEventListener"
> & {
  readonly document: {
    readonly activeElement: null | TField;
    readonly documentElement: { readonly clientHeight: number };
  };
  readonly scrollTo: (x: number, y: number) => void;
  readonly scrollX: number;
  readonly scrollY: number;
  readonly visualViewport?: null | Pick<
    VisualViewport,
    "addEventListener" | "height" | "removeEventListener" | "scale"
  >;
};

/** What the window shows, in CSS px. */
export type ViewportMetrics = {
  /** The visible height: the visual viewport's. */
  readonly height: number;
  /** The layout viewport's height, which an on-screen keyboard leaves alone. */
  readonly layoutHeight: number;
  /** The pinch zoom now. */
  readonly scale: number;
  /** The pinch zoom the last time the whole window showed: 1 until then. */
  readonly zoom: number;
};

/**
 * The height a full-window frame holds, or `undefined` to keep its CSS
 * height: it holds while something covers part of the window at the zoom it
 * had while it showed whole, as an on-screen keyboard does. A pinch zoom
 * past that shrinks the visible area too, and keeps the frame's height.
 */
export const fitHeightOf = ({
  height,
  layoutHeight,
  scale,
  zoom,
}: ViewportMetrics) =>
  scale <= zoom + 0.01 && height < layoutHeight - 1
    ? Math.round(height)
    : undefined;

/** The element that has the focus, inside any shadow roots on the way. */
const innermost = (field: FitField): FitField =>
  field.shadowRoot?.activeElement
    ? innermost(field.shadowRoot.activeElement)
    : field;

/** Whether `focused` takes text, so an on-screen keyboard serves it. */
export const isField = (focused: FitField): boolean => {
  const { isContentEditable, tagName, type } = innermost(focused);
  return (
    isContentEditable === true ||
    tagName === "TEXTAREA" ||
    tagName === "IFRAME" ||
    (tagName === "INPUT" && !KEYBOARDLESS.has(type ?? "text"))
  );
};

/** The focused element when it takes text and sits in `frame`. */
const fieldIn = <TField extends FitField>(
  view: FitWindow<TField>,
  frame: FitFrame<TField>,
) => {
  const focused = view.document.activeElement;
  return focused !== null && isField(focused) && frame.contains(focused)
    ? focused
    : undefined;
};

/**
 * Gives `frame` `height` while it shows the focused field whole, and scrolls
 * the document back to the top: the held frame already shows the field.
 * Otherwise gives the frame its CSS height back. The frame clips what
 * overflows it, as a header and a tall composer do in a short landscape
 * window, so a field it would cut off keeps the browser's own scroll, which
 * brings it into view. Says whether the frame holds the height.
 */
const hold = <TField extends FitField>(
  view: FitWindow<TField>,
  frame: FitFrame<TField>,
  height: number | undefined,
) => {
  const field = height === undefined ? undefined : fieldIn(view, frame);
  if (field !== undefined) frame.style.setProperty("height", `${height}px`);
  const held =
    field !== undefined &&
    field.getBoundingClientRect().bottom <=
      frame.getBoundingClientRect().bottom + 1;
  if (!held) frame.style.removeProperty("height");
  else if (view.scrollX !== 0 || view.scrollY !== 0) view.scrollTo(0, 0);
  return held;
};

const still = () => {
  // A browser with no visual viewport has nothing to follow.
};

/**
 * Sizes `frame` to the visible height while a field in it has the focus
 * behind an on-screen keyboard (`hold`). Follows each visual viewport
 * change, and each window scroll while it holds a height: a document scroll
 * moves both viewports together and may fire no visual viewport event.
 * Returns the call that stops and gives the frame its CSS height back.
 */
export const followFit = <TField extends FitField>(
  view: FitWindow<TField>,
  frame: FitFrame<TField>,
) => {
  const visual = view.visualViewport ?? undefined;
  if (visual === undefined) return still;
  let zoom = 1;
  let held = false;
  const follow = () => {
    const layoutHeight = view.document.documentElement.clientHeight;
    if (Math.abs(visual.height - layoutHeight) <= 1) zoom = visual.scale;
    const { height, scale } = visual;
    const fit = fitHeightOf({ height, layoutHeight, scale, zoom });
    held = hold(view, frame, fit);
  };
  const followScroll = () => {
    if (held) follow();
  };
  visual.addEventListener("resize", follow);
  visual.addEventListener("scroll", follow);
  view.addEventListener("scroll", followScroll);
  follow();
  return () => {
    visual.removeEventListener("resize", follow);
    visual.removeEventListener("scroll", follow);
    view.removeEventListener("scroll", followScroll);
    frame.style.removeProperty("height");
  };
};
