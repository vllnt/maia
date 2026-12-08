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

/**
 * A sheet a chip opens: it rises from the row over the transcript, full
 * width, placed by the row's outer box, so the scrolling row never clips it.
 */
export const SHEET =
  "absolute inset-x-1 bottom-full z-10 mb-2 flex flex-col gap-y-2 rounded-2xl border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] p-3 shadow-sm";

/** The goal chip with no goal yet: the same place, quieter. */
export const QUIET_CHIP = `${CHIP} shrink-0 border-dashed text-[oklch(var(--shell-text-secondary))]`;

/**
 * The chips over the composer: one line in the thumb's reach that never
 * wraps; it scrolls sideways when even a truncated goal leaves no room.
 * The outer box places a chip's sheet (`SHEET`) over the row, full width,
 * so the row keeps its one line while the sheet is open.
 * A notice sits below the chips and can wrap within the composer width.
 */
export const ChipRow = ({
  children,
  notice,
}: {
  readonly children: ReactNode;
  readonly notice?: ReactNode;
}) => (
  <>
    <div className="relative -mx-1">
      <div
        aria-label="Session at a glance"
        className="mb-[var(--shell-composer-gap)] flex gap-x-2 overflow-x-auto overscroll-x-contain px-1 py-0.5 [scrollbar-width:none] empty:hidden"
        role="group"
      >
        {children}
      </div>
    </div>
    {notice}
  </>
);
