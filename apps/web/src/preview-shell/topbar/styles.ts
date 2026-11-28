/*
 * The menu bar's shared classes: a 32 px bar of 24 px controls with 14 px
 * glyphs. Literal strings, so the Tailwind scanner sees every arbitrary value.
 */

/**
 * The shell's type family. The bar sets it for itself, and each menu and
 * popover sets it again, because those render in a portal under `body`.
 */
export const FONT = "font-[family-name:var(--shell-font-sans)]";

/** The mono family, for text meters. */
export const MONO = "font-[family-name:var(--font-mono)]";

/** The ring every focusable control takes: black or white, because colour is for status. */
export const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

/** A 14 px header glyph. */
export const ICON =
  "h-[var(--shell-header-icon)] w-[var(--shell-header-icon)] shrink-0";

/** A 24 px ghost icon button: secondary glyph, a hover fill, a filled state while its menu is open. */
export const ICON_BUTTON = `${FOCUS} inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))] data-[state=open]:bg-[oklch(var(--shell-row-hover))] data-[state=open]:text-[oklch(var(--shell-text-primary))]`;

/** A 24 px bordered control on the composer's surface: the search field. */
export const FIELD = `${FOCUS} flex h-6 items-center rounded-md border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] hover:border-[oklch(var(--shell-text-muted))]`;

/** A name in the menu strip: a flat 24 px target that fills while its menu is open or focused. */
export const MENU_TRIGGER = `${FOCUS} h-6 gap-0 rounded-md px-2 py-0 text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))] focus:bg-[oklch(var(--shell-row-hover))] focus:text-[oklch(var(--shell-text-primary))] data-[state=open]:bg-[oklch(var(--shell-row-hover))] data-[state=open]:text-[oklch(var(--shell-text-primary))]`;

/** Caps label of a menu or popover section: 11/16, 600, tracked. */
export const CAPS =
  "text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-muted))]";

/** Primary text, secondary text. */
export const TEXT_PRIMARY = "text-[oklch(var(--shell-text-primary))]";
export const TEXT_SECONDARY = "text-[oklch(var(--shell-text-secondary))]";

/** The glyph at the start of a menu row. */
export const ITEM_ICON = "mr-2 h-4 w-4";

/** The shortcut at the end of a menu row. */
export const SHORTCUT =
  "ml-6 text-[length:var(--shell-fs-meta)] tracking-normal text-[oklch(var(--shell-text-muted))]";

/** Why a menu row is off, on its own line under the label; secondary, as the row's own dimming fades it. */
export const REASON =
  "block whitespace-normal text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/** The library's separator has a negative margin on every side; this keeps one even gap above and below. */
export const SEPARATOR = "m-0 my-1";

/**
 * Lines a choice row up with the other rows: it drops the library's radio
 * glyph and left padding, and a check on the right marks the chosen row.
 */
export const CHECK_ROW = "group pl-2 [&>span:first-child]:hidden";
