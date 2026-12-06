"use client";

import {
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";

import {
  defaultRangeExtractor,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type Range,
  Virtualizer,
  type VirtualizerOptions,
} from "@tanstack/react-virtual";

/**
 * The one way the web app renders a long list (owner, 4 Dec): the DOM holds
 * the rows near the viewport, each measured once it renders, so a list
 * of thousands costs what a screen of it costs, and a row that arrives
 * renders the rows in view, not the list. Rows that arrive or grow above
 * the viewport leave the rows in view in place, in WebKit too, which has
 * no scroll anchoring (`holdAnchor`). It wraps `@tanstack/react-virtual`,
 * which no other file imports (its test checks).
 */
export type WindowedListProps<TItem> = {
  /** `ul` makes the list a list and each row a list item; `div` by default. */
  readonly as?: "div" | "ul";
  readonly className?: string;
  /** A row's height before it renders, in px; the list measures each row once it shows. */
  readonly estimate: number;
  /** Opens the list at its last row, as a chat opens at its newest message. */
  readonly fromEnd?: boolean;
  readonly id?: string;
  readonly items: readonly TItem[];
  /** The key of a row to keep in the DOM wherever the list scrolls, such as the message a link names. */
  readonly keep?: string;
  /** A key no other row has, the same for the row on every render. */
  readonly keyOf: (item: TItem) => string;
  /** Rows rendered past each edge of the viewport. */
  readonly overscan?: number;
  readonly renderItem: (item: TItem, index: number) => ReactNode;
  /**
   * The element that scrolls the list: the list's own box or one around it;
   * absent, the nearest one around it. A scroller that runs in reverse (`flex-direction: column-reverse`), as a
   * chat's does, keeps its newest rows in view as rows arrive and the rows on
   * screen in place as older ones arrive above; the list reads its offset
   * from the top all the same.
   */
  readonly scroller?: RefObject<HTMLElement | null>;
};

/** Rows rendered past each edge of the viewport by default: a fast flick shows no blank band. */
const OVERSCAN = 8;

/** A list this long or shorter renders every row: windowing it saves nothing worth a row a search cannot find. */
const WHOLE_UP_TO = 50;

/**
 * The viewport the list assumes before it measures its scroller: on the
 * server and in a first render, it renders a screen of rows.
 */
const FIRST_VIEWPORT = { height: 900, width: 0 };

type ListVirtualizer = Virtualizer<HTMLElement, Element>;

const reversed = (element: HTMLElement) =>
  getComputedStyle(element).flexDirection === "column-reverse";

/** How far a reversed scroller's `scrollTop`, 0 at its end and negative above, sits from its top. */
const shiftOf = (element: HTMLElement | null) =>
  element !== null && reversed(element)
    ? element.scrollHeight - element.clientHeight
    : 0;

/** The scroller's offset from its top, for a scroller in either direction. */
const observeOffset = (
  instance: ListVirtualizer,
  report: (offset: number, scrolling: boolean) => void,
) =>
  observeElementOffset(instance, (offset, scrolling) => {
    report(offset + shiftOf(instance.scrollElement), scrolling);
  });

/**
 * Scrolls to an offset from the top, for a scroller in either direction,
 * no further than its end. A list that opens at its end asks for
 * `Number.MAX_SAFE_INTEGER`: Chromium stops at the end, but WebKit
 * overflows on so large a value and lands a reversed scroller at its top.
 */
const scrollFrom = (
  offset: number,
  options: { adjustments?: number; behavior?: ScrollBehavior },
  instance: ListVirtualizer,
) => {
  const element = instance.scrollElement;
  const end =
    element === null ? offset : element.scrollHeight - element.clientHeight;
  elementScroll(Math.min(offset, end) - shiftOf(element), options, instance);
};

/** The first row in view of a scroller, where it sits from the scroller's top, and the scroller's offset then. */
type Anchor = {
  readonly row: Element;
  readonly scrollTop: number;
  readonly top: number;
};

/** Each scroller's anchor: one for every list the scroller holds. */
const anchors = new WeakMap<HTMLElement, Anchor>();

const ROW = "[data-index]";

/**
 * Notes the first row wholly below the top of `scroller`, else the one the
 * top cuts, which `holdAnchor` keeps in place.
 */
const noteAnchor = (scroller: HTMLElement) => {
  const top = scroller.getBoundingClientRect().top;
  const rows = [...scroller.querySelectorAll(ROW)];
  const row =
    rows.find((candidate) => candidate.getBoundingClientRect().top >= top) ??
    rows.find((candidate) => candidate.getBoundingClientRect().bottom > top);
  if (row === undefined) anchors.delete(scroller);
  else
    anchors.set(scroller, {
      row,
      scrollTop: scroller.scrollTop,
      top: row.getBoundingClientRect().top - top,
    });
};

/**
 * Keeps the rows in view where they were when rows arrive, leave or change
 * size above them, as a browser's scroll anchoring would; WebKit has none.
 * The scroller moves by as much as the noted row moved. A scroller at its
 * top shows what arrives there; a scroll since the note, the person's,
 * stays as it went.
 */
const holdAnchor = (scroller: HTMLElement) => {
  const anchor = anchors.get(scroller);
  if (
    anchor !== undefined &&
    anchor.row.isConnected &&
    anchor.scrollTop > 0 &&
    anchor.scrollTop === scroller.scrollTop
  ) {
    const moved =
      anchor.row.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      anchor.top;
    if (moved !== 0) scroller.scrollTop += moved;
  }
  noteAnchor(scroller);
};

/** The list leaves every scroll correction to `holdAnchor`, so no row moves twice. */
const noCorrection = () => false;

/** The rows near the viewport, and the kept row wherever it sits. */
const rangeWith = (kept: number) => (range: Range) => {
  const rows = defaultRangeExtractor(range);
  return kept < 0 || rows.includes(kept)
    ? rows
    : [...rows, kept].toSorted((a, b) => a - b);
};

/** The nearest element around `element` that scrolls. */
const scrollParentOf = (element: Element | null): HTMLElement | null => {
  const parent = element?.parentElement ?? null;
  if (parent === null) return null;
  return /auto|scroll/u.test(getComputedStyle(parent).overflowY)
    ? parent
    : scrollParentOf(parent);
};

/** How far the list's box starts below the top of what its scroller scrolls, in px. */
const marginOf = (box: Element | null, scroller: HTMLElement | null) =>
  box === null || scroller === null
    ? 0
    : Math.round(
        box.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop +
          shiftOf(scroller),
      );

/**
 * The list's scroller and how far below its top the list starts, read again
 * whenever what the scroller holds changes size: a list under a toolbar or
 * another group sits lower, and moves when that group folds. The rows in
 * view hold still (`holdAnchor`), except in a reversed scroller, which
 * holds its end itself.
 */
const usePlacement = (scroller?: RefObject<HTMLElement | null>) => {
  const box = useRef<HTMLElement>(null);
  const holds = useRef(false);
  const [margin, setMargin] = useState(0);
  const scrollerOf = () => scroller?.current ?? scrollParentOf(box.current);
  useLayoutEffect(() => {
    const element = scroller?.current ?? scrollParentOf(box.current);
    if (element === null) return;
    holds.current = !reversed(element);
    const observer = new ResizeObserver(() => {
      // What the scroller holds changed size: another list or group above may have grown.
      if (holds.current) holdAnchor(element);
      setMargin(marginOf(box.current, element));
      // A reversed scroller's offset from its top grows with what it holds
      // and fires no scroll event; this makes the list read it again.
      element.dispatchEvent(new Event("scroll"));
    });
    [...element.children].forEach((child) => {
      observer.observe(child);
    });
    // Every list in the scroller listens; the first to hear a scroll notes it.
    const note = () => {
      if (anchors.get(element)?.scrollTop !== element.scrollTop)
        noteAnchor(element);
    };
    if (holds.current)
      element.addEventListener("scroll", note, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", note);
    };
  }, [scroller]);
  // Rows this render added, removed or measured above the viewport.
  useLayoutEffect(() => {
    const element = scroller?.current ?? scrollParentOf(box.current);
    if (holds.current && element !== null) holdAnchor(element);
  });
  const place = (element: HTMLElement | null) => {
    box.current = element;
  };
  return { margin, place, scrollerOf };
};

/**
 * One list's virtualizer, kept across renders, as the library's own hook
 * keeps it: the list renders again when its range or row sizes change. It
 * stays out of the React Compiler, since the virtualizer answers from state
 * it holds itself and a memoized read would show stale rows.
 */
type ListOptions = VirtualizerOptions<HTMLElement, Element>;

/** The held virtualizer: a new holder renders the list again, the same virtualizer inside. */
type Held = { readonly virtualizer: ListVirtualizer };

const renderAgain = (held: Held): Held => ({ ...held });

const holderOf = (options: ListOptions): Held => {
  const virtualizer = new Virtualizer(options);
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = noCorrection;
  return { virtualizer };
};

const useListVirtualizer = (options: ListOptions) => {
  "use no memo";
  const [{ virtualizer }, rerender] = useReducer(
    renderAgain,
    options,
    holderOf,
  );
  virtualizer.setOptions({
    ...options,
    onChange: () => {
      rerender();
    },
  });
  useLayoutEffect(() => virtualizer._didMount(), [virtualizer]);
  useLayoutEffect(() => {
    virtualizer._willUpdate();
  });
  return virtualizer;
};

/** A long list whose DOM holds the rows near the viewport. */
export const WindowedList = <TItem,>({
  as: List = "div",
  className,
  estimate,
  fromEnd = false,
  id,
  items,
  keep,
  keyOf,
  overscan = OVERSCAN,
  renderItem,
  scroller,
}: WindowedListProps<TItem>) => {
  "use no memo";
  const { margin, place, scrollerOf } = usePlacement(scroller);
  const kept =
    keep === undefined ? -1 : items.findIndex((item) => keyOf(item) === keep);
  const virtualizer = useListVirtualizer({
    count: items.length,
    estimateSize: () => estimate,
    getItemKey: (index) => {
      const item = items[index];
      return item === undefined ? index : keyOf(item);
    },
    getScrollElement: scrollerOf,
    initialOffset: fromEnd ? Number.MAX_SAFE_INTEGER : 0,
    initialRect: FIRST_VIEWPORT,
    observeElementOffset: observeOffset,
    observeElementRect,
    overscan: items.length <= WHOLE_UP_TO ? items.length : overscan,
    rangeExtractor: rangeWith(kept),
    scrollMargin: margin,
    scrollToFn: scrollFrom,
  });
  const Row = List === "ul" ? "li" : "div";
  return (
    <List
      className={className}
      id={id}
      ref={place}
      style={{
        height: `${String(virtualizer.getTotalSize())}px`,
        position: "relative",
      }}
    >
      {virtualizer.getVirtualItems().map(({ index, key, start }) => {
        const item = items[index];
        return item === undefined ? null : (
          <Row
            data-index={index}
            key={key}
            ref={virtualizer.measureElement}
            style={{
              display: "flow-root",
              left: 0,
              position: "absolute",
              right: 0,
              top: 0,
              transform: `translateY(${String(start - margin)}px)`,
            }}
          >
            {renderItem(item, index)}
          </Row>
        );
      })}
    </List>
  );
};
