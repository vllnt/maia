import type { ReactNode } from "react";

/**
 * One chip: a 44 px touch target on phones and tablets, compact from the
 * desktop width on (1100 px, `DESKTOP_MIN_WIDTH`), so the web page and a
 * shell show the same row at the same size.
 */
export const CHIP =
  "inline-flex h-11 max-w-[min(24rem,75vw)] items-center gap-x-1.5 rounded-full border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] min-[1100px]:h-8";

/** A chip that names a state keeps its whole label. */
export const STATE_CHIP = `${CHIP} shrink-0`;

/**
 * The goal chip gives way first: it truncates further so the state chips
 * beside it stay in view on a phone.
 */
export const GOAL_CHIP = `${CHIP} min-w-24`;

/** The goal chip with no goal yet: the same place, quieter. */
export const QUIET_CHIP = `${CHIP} shrink-0 border-dashed text-[oklch(var(--shell-text-secondary))]`;

/**
 * The chips over the composer: one line in the thumb's reach that never
 * wraps; it scrolls sideways when even a truncated goal leaves no room. A chip that opens a sheet (`data-sheet`)
 * puts it on a line of its own above the others, full width.
 */
export const ChipRow = ({ children }: { readonly children: ReactNode }) => (
  <div
    aria-label="Session at a glance"
    className="-mx-1 mb-[var(--shell-composer-gap)] flex gap-x-2 gap-y-2 overflow-x-auto overscroll-x-contain px-1 py-0.5 [scrollbar-width:none] empty:hidden has-[[data-sheet]]:flex-wrap has-[[data-sheet]]:overflow-visible"
    role="group"
  >
    {children}
  </div>
);
