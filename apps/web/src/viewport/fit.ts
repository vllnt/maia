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
 */

/** The parts of `window` the fit reads and moves. */
export type FitWindow = {
  readonly document: {
    readonly documentElement: { readonly clientHeight: number };
  };
  readonly scrollTo: (x: number, y: number) => void;
  readonly scrollX: number;
  readonly scrollY: number;
  readonly visualViewport: null | Pick<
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
  /** The pinch zoom: 1 while the person has not zoomed. */
  readonly scale: number;
};

/**
 * The height a full-window frame holds, or `undefined` to keep its CSS
 * height: it holds while something covers part of an unzoomed window, as an
 * on-screen keyboard does. A pinch zoom shrinks the visible area too, and
 * keeps the frame's height.
 */
export const fitHeightOf = ({
  height,
  layoutHeight,
  scale,
}: ViewportMetrics) =>
  Math.abs(scale - 1) < 0.01 && height < layoutHeight - 1
    ? Math.floor(height)
    : undefined;

/** The height the frame holds in `view` now; `undefined` without a visual viewport. */
const fitHeightIn = (view: FitWindow) => {
  const visual = view.visualViewport;
  return visual === null
    ? undefined
    : fitHeightOf({
        height: visual.height,
        layoutHeight: view.document.documentElement.clientHeight,
        scale: visual.scale,
      });
};

const still = () => {
  // A browser with no visual viewport has nothing to follow.
};

/**
 * Hands `hold` the frame's height on every visual viewport change, and first
 * scrolls the document back to the top while the frame holds one: the held
 * frame already shows the focused field. Returns the call that stops
 * listening.
 */
export const followFit = (
  view: FitWindow,
  hold: (height: number | undefined) => void,
) => {
  const visual = view.visualViewport;
  if (visual === null) return still;
  const follow = () => {
    const height = fitHeightIn(view);
    if (height !== undefined && (view.scrollX !== 0 || view.scrollY !== 0))
      view.scrollTo(0, 0);
    hold(height);
  };
  visual.addEventListener("resize", follow);
  visual.addEventListener("scroll", follow);
  return () => {
    visual.removeEventListener("resize", follow);
    visual.removeEventListener("scroll", follow);
  };
};
