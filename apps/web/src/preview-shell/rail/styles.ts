/*
 * The rail's shared row classes (SPEC.md section 4). Literal strings, so the
 * Tailwind scanner sees every arbitrary value.
 */

/** Every focusable rail row: the hover fill, the rounded focus ring, no outline, and 44 px on a touch screen. */
export const ROW_BASE =
  "flex w-full items-center rounded-[var(--shell-rail-row-radius)] border border-transparent text-left outline-none hover:bg-[oklch(var(--shell-rail-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] [@media(pointer:coarse)]:min-h-11";

/** The selected row: the active fill and its 1px edge. */
export const ROW_ACTIVE =
  "border-[oklch(var(--shell-rail-row-active-border))] bg-[oklch(var(--shell-rail-row-active))] hover:bg-[oklch(var(--shell-rail-row-active))]";

/** A 33 px row with an 18 px icon at x 10 and its label at x 34 (Projects, Assistant, Tasks, Settings). */
export const ROW_TALL =
  "h-[var(--shell-rail-project-h)] gap-x-[var(--shell-rail-icon-gap)] pl-[var(--shell-rail-row-pad-l)] pr-[var(--shell-rail-row-pad-r)]";

/** A 26 px row with an 18 px icon slot at x 10 (Workspace Agents, Routines). */
export const ROW_COMPACT =
  "h-[var(--shell-rail-session-h)] gap-x-[var(--shell-rail-icon-gap)] pl-[var(--shell-rail-row-pad-l)] pr-[var(--shell-rail-row-pad-r)]";

/** A 26 px row under a Project: its icon at x 34, under the Project's name (Home, Agents, Settings). */
export const ROW_NESTED =
  "h-[var(--shell-rail-session-h)] gap-x-2 pl-[calc(var(--shell-rail-row-pad-l)+var(--shell-rail-project-icon)+var(--shell-rail-icon-gap))] pr-[var(--shell-rail-row-pad-r)]";

/** An 18 px slot that centres a 14 px glyph. */
export const ICON_SLOT =
  "inline-flex h-[var(--shell-rail-project-icon)] w-[var(--shell-rail-project-icon)] shrink-0 items-center justify-center";

/** A 14 px rail glyph. */
export const ICON = "h-3.5 w-3.5 shrink-0";

/** Row label type: 13/18. */
export const LABEL =
  "min-w-0 flex-1 truncate text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]";

/** Right-hand meta type: 12/16, dim, tabular. */
export const META =
  "shrink-0 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] tabular-nums text-[oklch(var(--shell-rail-text-dim))]";

/** Caps header label: 11/16, 600, tracked, dim. */
export const CAPS =
  "text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-rail-text-dim))]";

/** Primary text, for names. */
export const TEXT_STRONG = "text-[oklch(var(--shell-text-primary))]";

/** The rail's default text. */
export const TEXT_RAIL = "text-[oklch(var(--shell-rail-text))]";

/** Dim rail text and glyphs. */
export const TEXT_DIM = "text-[oklch(var(--shell-rail-text-dim))]";
