/**
 * Scroll anchoring for the lists in one scroller, as a browser's own keeps
 * the rows in view still, for WebKit on iOS 26, which has none: rows that
 * arrive or leave above the viewport leave the first row in view in place.
 * A finger owns the scroller: iOS ignores a write while it drags and stops
 * the momentum after it, so a correction then waits until the scroll
 * settles, and none lands while the scroller bounces past an edge.
 */

/** The first row in view, where it sits from the scroller's top, and the scroller's offset then. */
type Anchor = {
  readonly row: Element;
  readonly scrollTop: number;
  readonly top: number;
};

/** What one scroller's lists share. */
type Hold = {
  anchor?: Anchor;
  /** A finger is on the scroller. */
  down: boolean;
  /** A note waits for the next frame. */
  noting: boolean;
  /** How far the scroller still has to move, in px, once the scroll settles. */
  owed: number;
  /** Frames since the gesture last scrolled. */
  quiet: number;
  /** Counts the gestures, so a settle a new touch overtook stops. */
  runs: number;
  /** The finger lifted and the scroll has not settled yet. */
  settling: boolean;
};

const holds = new WeakMap<HTMLElement, Hold>();

const holdOf = (scroller: HTMLElement) => {
  const known = holds.get(scroller);
  if (known !== undefined) return known;
  const hold: Hold = {
    down: false,
    noting: false,
    owed: 0,
    quiet: 0,
    runs: 0,
    settling: false,
  };
  holds.set(scroller, hold);
  return hold;
};

const ROW = "[data-index]";

/**
 * Quiet frames that end a gesture: 167 ms at 120 Hz, past the 150 ms the
 * virtualizer waits, so its own held corrections land first.
 */
const QUIET_FRAMES = 20;

/** Notes the first row wholly below the scroller's top, else the one the top cuts. */
const note = (scroller: HTMLElement, hold: Hold) => {
  const top = scroller.getBoundingClientRect().top;
  const rows = [...scroller.querySelectorAll(ROW)];
  const row =
    rows.find((candidate) => candidate.getBoundingClientRect().top >= top) ??
    rows.find((candidate) => candidate.getBoundingClientRect().bottom > top);
  hold.anchor =
    row === undefined
      ? undefined
      : {
          row,
          scrollTop: scroller.scrollTop,
          top: row.getBoundingClientRect().top - top,
        };
};

/** The rubber-band bounce: WebKit drops a write made while it runs. */
const pastEdge = (scroller: HTMLElement) =>
  scroller.scrollTop < 0 ||
  scroller.scrollTop > scroller.scrollHeight - scroller.clientHeight;

/** Moves the scroller by what it owes once the gesture's scroll goes quiet. */
const settle = (scroller: HTMLElement, hold: Hold) => {
  hold.quiet = 0;
  if (hold.settling) return;
  hold.settling = true;
  const run = hold.runs;
  const tick = () => {
    if (!hold.settling || hold.runs !== run) return;
    hold.quiet += 1;
    if (hold.quiet < QUIET_FRAMES || pastEdge(scroller)) {
      requestAnimationFrame(tick);
      return;
    }
    hold.settling = false;
    if (hold.owed !== 0) scroller.scrollTop += hold.owed;
    hold.owed = 0;
    note(scroller, hold);
  };
  requestAnimationFrame(tick);
};

/**
 * Keeps the noted row in place after rows arrived or left above it: the
 * scroller moves by as much as the row moved, at once, or once the gesture
 * ends. A scroller at its top shows what arrives there; a scroll since the
 * note, the person's or the browser's own anchoring, stays.
 */
export const holdAnchor = (scroller: HTMLElement) => {
  const hold = holdOf(scroller);
  const { anchor, down, settling } = hold;
  if (
    anchor?.row.isConnected === true &&
    anchor.scrollTop > 0 &&
    anchor.scrollTop === scroller.scrollTop
  ) {
    const moved =
      anchor.row.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      anchor.top;
    if (down || settling || pastEdge(scroller)) {
      hold.owed += moved;
      if (!down) settle(scroller, hold);
    } else if (moved !== 0) scroller.scrollTop += moved;
  }
  note(scroller, hold);
};

/**
 * Notes the row in view on the next frame, once a render placed and
 * measured its rows: a note from before would name a row whose place the
 * render changed. A change in the same render compares with the note from
 * before it, so the note waits.
 */
export const noteSoon = (scroller: HTMLElement) => {
  const hold = holdOf(scroller);
  if (hold.noting) return;
  hold.noting = true;
  requestAnimationFrame(() => {
    hold.noting = false;
    note(scroller, hold);
  });
};

/**
 * The virtualizer scrolled `by` px to keep its rows still as a row above
 * changed size, which moves the rows below once the list renders again.
 * Until then the noted row sits `by` px off, and that scroll was not the
 * person's: the note moves with it.
 */
export const keepNote = (scroller: HTMLElement, by: number) => {
  const hold = holds.get(scroller);
  if (hold?.anchor !== undefined)
    hold.anchor = {
      ...hold.anchor,
      scrollTop: scroller.scrollTop,
      top: hold.anchor.top - by,
    };
};

const LISTENING = { capture: true, passive: true } as const;

/**
 * Follows the scroller for `holdAnchor`: notes the row in view after each
 * scroll, and the touch gesture. Returns the function that stops.
 */
export const followScroller = (scroller: HTMLElement) => {
  const hold = holdOf(scroller);
  const onScroll = () => {
    if (hold.anchor?.scrollTop !== scroller.scrollTop) note(scroller, hold);
    // Momentum after the finger lifts: the gesture runs while it scrolls.
    if (hold.settling) hold.quiet = 0;
  };
  const onDown = () => {
    hold.down = true;
    hold.runs += 1;
    hold.settling = false;
  };
  const onUp = () => {
    hold.down = false;
    settle(scroller, hold);
  };
  scroller.addEventListener("scroll", onScroll, LISTENING);
  scroller.addEventListener("touchstart", onDown, LISTENING);
  scroller.addEventListener("touchend", onUp, LISTENING);
  scroller.addEventListener("touchcancel", onUp, LISTENING);
  return () => {
    scroller.removeEventListener("scroll", onScroll, LISTENING);
    scroller.removeEventListener("touchstart", onDown, LISTENING);
    scroller.removeEventListener("touchend", onUp, LISTENING);
    scroller.removeEventListener("touchcancel", onUp, LISTENING);
  };
};
