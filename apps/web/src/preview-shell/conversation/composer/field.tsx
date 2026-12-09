"use client";

import { type KeyboardEvent, useEffect, useRef } from "react";

export type ComposerFieldProps = {
  /** The id of the highlighted menu row while a menu is open. */
  readonly activeId?: string;
  readonly draft: string;
  readonly focusOnMount: boolean;
  /** The id of the open menu's list; present when a menu can open. */
  readonly listId?: string;
  readonly onCaret: (caret: number) => void;
  readonly onChange: (value: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly open: boolean;
  /** Puts the caret here after a mention filled in; absent leaves the caret where the person put it. */
  readonly placeAt?: number;
  readonly placeholder: string;
};

/**
 * Whether the focus sits in an open menu. A dialog needs no check: it traps
 * the focus itself, and the launcher's is still closing when a New Session
 * page mounts and focuses its field.
 */
const inMenu = (element: Element | null) =>
  element?.closest('[role="menu"], [role="menubar"]') != null;

/**
 * At 16 px on a phone, so its browser never zooms in on the field. In a
 * one-line box (`data-compact`) the text stays on one line and scrolls
 * sideways, like an input, until the box gives it a row of its own; a
 * longer placeholder ends in an ellipsis.
 */
const FIELD_TEXT =
  "whitespace-pre-wrap break-words py-4 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] max-md:text-base max-md:leading-6 max-md:group-data-[compact]/composer:whitespace-pre max-md:group-data-[compact]/composer:py-2.5";

/**
 * The text field. A hidden copy of the text (the placeholder while the
 * field is empty) sits in the same grid cell, so the field grows with its text up to
 * a limit and then scrolls. With a menu in
 * reach the field is a combobox that names the highlighted row, and it reports
 * its caret so a typed `@`, `#` or `~` finds its menu.
 */
export const ComposerField = ({
  activeId,
  draft,
  focusOnMount,
  listId,
  onCaret,
  onChange,
  onKeyDown,
  open,
  placeAt,
  placeholder,
}: ComposerFieldProps) => {
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // An open menu keeps the focus: the Node's data can empty the chat while
    // a person works a menu, and taking the focus would shut it.
    if (focusOnMount && !inMenu(document.activeElement))
      input.current?.focus({ preventScroll: true });
  }, [focusOnMount]);
  useEffect(() => {
    if (placeAt !== undefined)
      input.current?.setSelectionRange(placeAt, placeAt);
  }, [draft, placeAt]);
  return (
    <div
      className="grid min-w-0 flex-1 max-md:col-start-2 max-md:grid-cols-[minmax(0,1fr)] max-md:row-start-1"
      title={draft === "" ? placeholder : undefined}
    >
      <div
        aria-hidden="true"
        className={`${FIELD_TEXT} pointer-events-none invisible max-h-48 overflow-hidden [grid-area:1/1/2/2] ${draft === "" ? "max-md:group-data-[compact]/composer:visible max-md:group-data-[compact]/composer:text-ellipsis text-[oklch(var(--shell-text-placeholder))]" : ""}`}
      >
        {/* The sizer paints the compact placeholder so it ellipsizes even while the textarea holds focus. */}
        {`${draft === "" ? placeholder : draft} `}
      </div>
      <textarea
        aria-activedescendant={open ? activeId : undefined}
        aria-autocomplete={listId === undefined ? undefined : "list"}
        aria-controls={open ? listId : undefined}
        aria-expanded={listId === undefined ? undefined : open}
        aria-label="Message"
        className={`${FIELD_TEXT} max-h-48 min-h-0 resize-none overflow-y-auto border-0 max-md:group-data-[compact]/composer:placeholder-shown:overflow-hidden max-md:group-data-[compact]/composer:placeholder:text-transparent max-md:group-data-[compact]/composer:[scrollbar-width:none] bg-transparent text-[oklch(var(--shell-text-primary))] outline-none [grid-area:1/1/2/2] placeholder:text-[oklch(var(--shell-text-placeholder))]`}
        onChange={(event) => {
          onCaret(event.target.selectionStart);
          onChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
        onSelect={(event) => {
          onCaret(event.currentTarget.selectionStart);
        }}
        placeholder={placeholder}
        ref={input}
        role={listId === undefined ? undefined : "combobox"}
        rows={1}
        value={draft}
      />
    </div>
  );
};
