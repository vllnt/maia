/**
 * Scroll anchoring for the lists in one scroller, as a browser's own keeps
 * the rows in view still, for WebKit on iOS 26, which has none: rows that
 * arrive, leave or change size above the viewport leave the first row in
 * view in place. The virtualizer corrects a row of its own list that
 * changes size; this covers what it cannot see, such as rows that arrive
 * or another list above that grows.
 *
 * A finger owns the scroller: iOS ignores a write while it drags and stops
 * the momentum after one, so a correction then waits until the scroll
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
  /** Fingers on the scroller. */
  fingers: number;
  /** A correction waits for the next frame, where it compares with the note from before. */
  holding: boolean;
  /** The lists that follow the scroller. */
  lists: number;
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
  /** Stops following the scroller's events. */
  stop?: () => void;
};

const holds = new WeakMap<HTMLElement, Hold>();

const holdOf = (scroller: HTMLElement) => {
  const known = holds.get(scroller);
  if (known !== undefined) return known;
  const hold: Hold = {
    fingers: 0,
    holding: false,
    lists: 0,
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

/** Frames a settle waits for the scroll to go quiet before it writes anyway: about 5 s. */
const MOST_FRAMES = 300;

/** Writes a settle tries before it lets a correction the browser keeps dropping go. */
const MOST_WRITES = 3;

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

/** The rubber-band bounce, past either edge by more than a fractional px: WebKit drops a write made while it runs. */
const pastEdge = (scroller: HTMLElement) =>
  scroller.scrollTop < -1 ||
  scroller.scrollTop > scroller.scrollHeight - scroller.clientHeight + 1;

/**
 * Moves the scroller by what it owes, and keeps what a dropped write left
 * owing for the next try. True once the scroller owes nothing.
 */
const pay = (scroller: HTMLElement, hold: Hold) => {
  const from = scroller.scrollTop;
  scroller.scrollTop = from + hold.owed;
  const left = hold.owed - (scroller.scrollTop - from);
  hold.owed = Math.abs(left) > 1 ? left : 0;
  return hold.owed === 0;
};

/** Moves the scroller by what it owes once the gesture's scroll goes quiet. */
const settle = (scroller: HTMLElement, hold: Hold, writes = 0) => {
  hold.quiet = 0;
  if (hold.settling) return;
  hold.settling = true;
  const run = hold.runs;
  let frames = 0;
  const tick = () => {
    if (!hold.settling || hold.runs !== run) return;
    hold.quiet += 1;
    frames += 1;
    const waiting =
      frames < MOST_FRAMES && (hold.quiet < QUIET_FRAMES || pastEdge(scroller));
    if (waiting) {
      requestAnimationFrame(tick);
      return;
    }
    hold.settling = false;
    if (!pay(scroller, hold) && writes + 1 < MOST_WRITES)
      settle(scroller, hold, writes + 1);
    else hold.owed = 0;
    note(scroller, hold);
  };
  requestAnimationFrame(tick);
};

/**
 * Keeps the noted row in place after rows arrived, left or changed size
 * above it: the scroller moves by as much as the row moved, at once, or
 * once the gesture ends. A scroller at its top shows what arrives there; a
 * scroll since the note, the person's or the browser's own anchoring,
 * stays. With `list`, it holds a noted row of that list alone, and leaves
 * the note of another list's row to that list.
 */
export const holdAnchor = (scroller: HTMLElement, list?: Element | null) => {
  const hold = holdOf(scroller);
  const { anchor, fingers, settling } = hold;
  if (
    list !== undefined &&
    anchor !== undefined &&
    list?.contains(anchor.row) !== true
  )
    return;
  if (
    anchor?.row.isConnected === true &&
    anchor.scrollTop > 0 &&
    anchor.scrollTop === scroller.scrollTop
  ) {
    const moved =
      anchor.row.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      anchor.top;
    if (fingers > 0 || settling || pastEdge(scroller)) {
      hold.owed += moved;
      if (fingers === 0) settle(scroller, hold);
    } else if (moved !== 0) {
      hold.owed = moved;
      if (!pay(scroller, hold)) settle(scroller, hold);
    }
  }
  note(scroller, hold);
};

/**
 * Holds the row in view on the next frame, once the virtualizer has drawn
 * the rows a change brought at their measured sizes; the note from before
 * the change stays until then.
 */
export const holdSoon = (scroller: HTMLElement) => {
  const hold = holdOf(scroller);
  if (hold.holding) return;
  hold.holding = true;
  requestAnimationFrame(() => {
    hold.holding = false;
    holdAnchor(scroller);
  });
};

/**
 * Notes the row in view on the next frame, once a render placed and
 * measured its rows: a note from before would name a row whose place the
 * render changed. A correction on its way keeps the note it compares with.
 */
export const noteSoon = (scroller: HTMLElement) => {
  const hold = holdOf(scroller);
  if (hold.noting) return;
  hold.noting = true;
  requestAnimationFrame(() => {
    hold.noting = false;
    if (!hold.holding) note(scroller, hold);
  });
};

/**
 * The virtualizer scrolled to keep its rows still as a row of its list
 * changed size: the note stands at the new offset, since that scroll was
 * not the person's.
 */
export const keepNote = (scroller: HTMLElement) => {
  const hold = holds.get(scroller);
  if (hold?.anchor !== undefined)
    hold.anchor = { ...hold.anchor, scrollTop: scroller.scrollTop };
};

const LISTENING = { capture: true, passive: true } as const;

const ENDING = { ...LISTENING, once: true } as const;

/** The fingers a touch event leaves on the screen. */
const fingersOf = (event: Event) =>
  "touches" in event && event.touches instanceof Object
    ? (event as TouchEvent).touches.length
    : 0;

/** Starts following a scroller's scrolls and touches, the first list that asks. */
const listen = (scroller: HTMLElement, hold: Hold) => {
  const onScroll = () => {
    if (hold.anchor?.scrollTop !== scroller.scrollTop) note(scroller, hold);
    // Momentum after the finger lifts: the gesture runs while it scrolls.
    if (hold.settling) hold.quiet = 0;
  };
  const onUp = (event: Event) => {
    // A row's listener can outlive the lists that followed the scroller.
    if (holds.get(scroller) !== hold) return;
    hold.fingers = fingersOf(event);
    if (hold.fingers === 0) settle(scroller, hold);
  };
  const onDown = (event: Event) => {
    hold.fingers = Math.max(1, fingersOf(event));
    hold.runs += 1;
    hold.settling = false;
    // A touch ends on the element it started on: a row that unmounts under
    // the finger hears the end the scroller no longer does.
    event.target?.addEventListener("touchend", onUp, ENDING);
    event.target?.addEventListener("touchcancel", onUp, ENDING);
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

/**
 * Follows the scroller for `holdAnchor` while a list in it asks: notes the
 * row in view after each scroll, and the touch gesture. Returns the
 * function that stops; the last list to stop forgets the scroller.
 */
export const followScroller = (scroller: HTMLElement) => {
  const hold = holdOf(scroller);
  hold.lists += 1;
  hold.stop ??= listen(scroller, hold);
  return () => {
    hold.lists -= 1;
    if (hold.lists > 0) return;
    hold.stop?.();
    hold.settling = false;
    holds.delete(scroller);
  };
};
