/**
 * Tab dragging and tab keys, as pure functions: when a press becomes a drag,
 * where a dropped tab lands, and what a key does on a focused tab.
 */

/** A pointer that travels this far with the button down drags the tab. */
export const DRAG_THRESHOLD_PX = 4;

export const isDrag = (dx: number, dy: number) =>
  Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX;

/** The insert index for a pointer at `x` among tabs whose horizontal centres are `centres`. */
export const dropIndexOf = (centres: readonly number[], x: number) =>
  centres.filter((centre) => centre < x).length;

export type TabKey =
  | { readonly index: number; readonly kind: "focus" }
  | { readonly index: number; readonly kind: "reorder" }
  | { readonly kind: "close" }
  | { readonly kind: "none" };

/** An arrow's step along the strip; any other key steps nowhere. */
const stepOf = (key: string) => {
  if (key === "ArrowLeft") return -1;
  if (key === "ArrowRight") return 1;
  return 0;
};

/**
 * A key on a focused tab: the arrows, Home and End move between tabs,
 * Alt+Shift with an arrow moves the tab itself, Delete closes it.
 */
export const tabKeyOf = (
  key: string,
  modifiers: { readonly altKey: boolean; readonly shiftKey: boolean },
  { count, index }: { readonly count: number; readonly index: number },
): TabKey => {
  const last = count - 1;
  const step = stepOf(key);
  if (step !== 0 && modifiers.altKey && modifiers.shiftKey) {
    const target = Math.max(0, Math.min(last, index + step));
    if (target === index) return { kind: "none" };
    return { index: step > 0 ? target + 1 : target, kind: "reorder" };
  }
  if (modifiers.altKey || modifiers.shiftKey) return { kind: "none" };
  if (step !== 0)
    return { index: (index + step + count) % count, kind: "focus" };
  if (key === "Home") return { index: 0, kind: "focus" };
  if (key === "End") return { index: last, kind: "focus" };
  if (key === "Delete") return { kind: "close" };
  return { kind: "none" };
};

/** Ctrl+` (and Cmd+` where the system lets it through) focuses the terminal. */
export const isFocusTerminalKey = (press: {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly key: string;
  readonly metaKey: boolean;
}) => press.key === "`" && (press.ctrlKey || press.metaKey) && !press.altKey;

/** The gap between two tabs and the width of the "more" button, in px. */
export const TAB_GAP_PX = 4;
export const MORE_BUTTON_PX = 32;

/**
 * A tab's width from its label, matching the tab style: 8 px padding each
 * side, a 14 px icon, an 8 px gap, 8.4 px a character (the monospace advance,
 * 0.6 em, at 14 px), and 22 px for a close button.
 */
export const tabWidthOf = (label: string, closable: boolean) =>
  Math.ceil(16 + 14 + 8 + label.length * 8.4 + (closable ? 22 : 0));

const spanOf = (widths: readonly number[], indexes: readonly number[]) =>
  indexes.reduce((sum, index) => sum + (widths[index] ?? 0) + TAB_GAP_PX, 0);

/**
 * Which tabs fit in `available` px, by index: leading tabs in order, plus
 * the active one, which always shows. The rest go to the "more" menu, whose
 * button takes room once anything overflows.
 */
export const overflowOf = (
  widths: readonly number[],
  available: number,
  active: number,
): {
  readonly hidden: readonly number[];
  readonly shown: readonly number[];
} => {
  const all = widths.map((_, index) => index);
  if (spanOf(widths, all) <= available) return { hidden: [], shown: all };
  const budget = available - MORE_BUTTON_PX;
  const keep = all.filter((index) => index === active);
  const shown = all.reduce<readonly number[]>(
    (taken, index) =>
      index !== active && spanOf(widths, [...taken, ...keep, index]) <= budget
        ? [...taken, index]
        : taken,
    [],
  );
  const visible = [...shown, ...keep].toSorted((left, right) => left - right);
  return {
    hidden: all.filter((index) => !visible.includes(index)),
    shown: visible,
  };
};

/** A tab drawn as its icon alone: its padding, its icon and any close button. */
export const tabIconWidthOf = (closable: boolean) =>
  16 + 14 + (closable ? 22 : 0);

/**
 * Which tabs a strip shows in `available` px, and whether the inactive ones
 * show their icon alone. Every tab keeps its label while they all fit;
 * past that, the inactive tabs drop their labels (`compact` widths), and
 * what still does not fit goes behind the "more" button.
 */
export const stripFitOf = (
  widths: {
    readonly compact: readonly number[];
    readonly full: readonly number[];
  },
  available: number,
  active: number,
) => {
  const full = overflowOf(widths.full, available, active);
  return full.hidden.length === 0
    ? { ...full, compact: false }
    : { ...overflowOf(widths.compact, available, active), compact: true };
};
