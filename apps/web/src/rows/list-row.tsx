import { cn } from "@vllnt/ui";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/*
 * The one list row of the shell (owner, 7 Dec: "make it consistent and
 * listing consistent across entire UIs"). Every list renders its rows with
 * `ListRowBody` inside its own link, button or tree item, and gives that
 * element `listRowClass`; `ListGroupHeading` heads each group. The row's
 * height comes from the subtitle alone: one line is `--shell-row-h`, a title
 * over a muted line `--shell-thread-row-h`, and both shrink in the compact
 * theme. Literal strings, so the Tailwind scanner sees every arbitrary value.
 */

const ROW =
  "flex w-full min-w-0 shrink-0 items-center gap-x-[var(--shell-thread-col-gap)] rounded-[var(--shell-rail-row-radius)] px-[var(--shell-thread-row-pad-x)] text-left";
/** A row a person can press fills on hover and rings on focus. */
const PRESSABLE =
  "outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
/** A finger needs 44 px: one line grows to it on a touch screen, so a 44 px control in it never reaches the next row. */
const ONE_LINE = "h-[var(--shell-row-h)] [@media(pointer:coarse)]:min-h-11";
const TWO_LINES = "h-[var(--shell-thread-row-h)]";
const SELECTED =
  "bg-[oklch(var(--shell-rail-row-active))] hover:bg-[oklch(var(--shell-rail-row-active))]";

/**
 * The classes of a row's own element: its height, insets, hover fill, the
 * selected fill and the keyboard focus ring. The element states the
 * selection itself (`aria-current` or `aria-selected`).
 */
export const listRowClass = ({
  pressable = true,
  selected = false,
  twoLines = false,
}: {
  /** False for a row a person reads but cannot press, such as a Page's live rows: no hover fill and no focus ring. */
  readonly pressable?: boolean;
  readonly selected?: boolean;
  /** The row shows a subtitle under its title. */
  readonly twoLines?: boolean;
} = {}) =>
  cn(
    ROW,
    pressable && PRESSABLE,
    twoLines ? TWO_LINES : ONE_LINE,
    selected && SELECTED,
  );

/**
 * A control inside a row, such as Chat or Remove: 44 px on a touch screen,
 * where a finger presses it, and its own size under a mouse (UI-AUDIT 26).
 */
export const TOUCH_TARGET =
  "[@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11";

const DOT_SLOT =
  "flex h-[var(--shell-thread-dot)] w-[var(--shell-thread-dot)] min-w-max shrink-0 items-center justify-center";
/** 18 px wide, so a 14 px logo and an 18 px avatar share one axis. */
const ICON_SLOT =
  "flex h-[var(--shell-rail-project-icon)] w-[var(--shell-rail-project-icon)] shrink-0 items-center justify-center";
/** A name field in the title's place (Rename) takes the whole line. */
const TITLE =
  "min-w-0 truncate has-[input]:flex-1 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]";
const SUBTITLE =
  "block min-w-0 truncate text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
const TIME =
  "shrink-0 whitespace-nowrap text-right text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] tabular-nums text-[oklch(var(--shell-text-muted))]";

export type ListRowSlots = {
  /** Anything after the time, such as a count or a button. */
  readonly end?: ReactNode;
  /** The 18 px icon slot: an executor logo, an avatar or a glyph, centred. */
  readonly icon?: ReactNode;
  /** Marks before the title, where a row's hover actions never cover them. */
  readonly lead?: ReactNode;
  /** Marks after the title: badges, pins, counts. */
  readonly marks?: ReactNode;
  /** The status slot, at least 8 px wide for a dot or ring and wider for a spinner. */
  readonly status?: ReactNode;
  /** The title in the semibold weight: something the person has not read yet. */
  readonly strong?: boolean;
  /** One muted line under the title, cut to the row. */
  readonly subtitle?: ReactNode;
  readonly subtitleText?: string;
  /** The time at the end: muted, tabular, right-aligned. */
  readonly time?: ReactNode;
  /** Classes the time takes besides its own, such as hiding it while a menu shows. */
  readonly timeClassName?: string;
  readonly title: ReactNode;
  /** The whole title on hover, where the row cuts it. */
  readonly titleText?: string;
};

/**
 * What a list row shows, in its slots: status, icon, the title over one
 * muted line, the time and the end. Inline elements alone, so it sits in a
 * link or a button.
 */
export const ListRowBody = ({
  end,
  icon,
  lead,
  marks,
  status,
  strong = false,
  subtitle,
  subtitleText,
  time,
  timeClassName,
  title,
  titleText,
}: ListRowSlots) => (
  <>
    {status === undefined ? null : <span className={DOT_SLOT}>{status}</span>}
    {icon === undefined ? null : <span className={ICON_SLOT}>{icon}</span>}
    <span className="flex min-w-0 flex-1 flex-col justify-center">
      <span className="flex min-w-0 items-center gap-x-1.5">
        {lead}
        <span
          className={cn(
            TITLE,
            strong
              ? "font-[var(--shell-fw-semibold)]"
              : "font-[var(--shell-fw-medium)]",
          )}
          title={titleText}
        >
          {title}
        </span>
        {marks}
      </span>
      {subtitle === undefined ? null : (
        <span className={SUBTITLE} title={subtitleText}>
          {subtitle}
        </span>
      )}
    </span>
    {time === undefined ? null : (
      <span className={cn(TIME, timeClassName)}>{time}</span>
    )}
    {end}
  </>
);

const CAPS =
  "text-[length:var(--shell-fs-caps)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)]";
const HEADING =
  "flex min-w-0 items-center gap-x-1.5 rounded-[var(--radius-control)] outline-none focus-visible:ring-2 focus-visible:ring-ring";

export type ListGroupHeadingProps = {
  readonly count?: number;
  readonly label: string;
  /** The label is a name to keep as written, such as a branch: never in capitals. */
  readonly name?: boolean;
  /** Present, the heading is a button that folds or opens its rows. */
  readonly toggle?: {
    readonly collapsed: boolean;
    /** The rows' element, while they show. */
    readonly controls?: string;
    readonly onToggle: () => void;
  };
  /** What waits on the person: the needs-you colour. */
  readonly urgent?: boolean;
};

/**
 * A group's heading: the label and its count, in the quiet caps every list
 * shares, and a chevron when it folds its rows. Hover brightens the text and
 * fills nothing, so a heading never reads as a chip.
 */
export const ListGroupHeading = ({
  count,
  label,
  name = false,
  toggle,
  urgent = false,
}: ListGroupHeadingProps) => {
  const tone = urgent
    ? "text-[oklch(var(--status-needs-you))]"
    : "text-[oklch(var(--shell-text-secondary))]";
  const words = cn(CAPS, name && "font-mono normal-case tracking-normal", tone);
  const tally =
    count === undefined ? null : (
      <span
        className={cn(
          "tabular-nums",
          urgent
            ? "text-[oklch(var(--status-needs-you))] dark:text-[oklch(var(--status-needs-you)/0.6)]"
            : "text-[oklch(var(--shell-text-muted))]",
        )}
      >
        {count}
      </span>
    );
  return (
    <h3 className="flex h-[var(--shell-thread-group-head-h)] min-w-0 items-center">
      {toggle === undefined ? (
        <span className={cn(HEADING, words)}>
          <span className="truncate">{label}</span>
          {tally}
        </span>
      ) : (
        <button
          aria-controls={toggle.collapsed ? undefined : toggle.controls}
          aria-expanded={!toggle.collapsed}
          className={cn(
            HEADING,
            words,
            !urgent && "hover:text-[oklch(var(--shell-text-primary))]",
          )}
          onClick={() => {
            toggle.onToggle();
          }}
          type="button"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "h-3 w-3 shrink-0 transition-transform",
              toggle.collapsed ? undefined : "rotate-90",
            )}
            strokeWidth={2}
          />
          <span className="truncate">{label}</span>
          {tally}
        </button>
      )}
    </h3>
  );
};
