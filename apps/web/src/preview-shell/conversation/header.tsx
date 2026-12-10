"use client";

import { type ReactNode, useEffect, useState } from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@vllnt/ui";
import { Archive, Shrink, UserRound } from "lucide-react";

import { TOUCH_TARGET } from "../../rows";
import { activeLayer, isTextField, onWindowKeyDown } from "../frame";

import { type HeaderMark, HeaderTile } from "./marks";
import { NameField } from "./name-field";

export type HeaderProps = {
  /** Set for an Agent's chat: adds a Profile button that stays inert until `onOpen` arrives. */
  readonly agent?: { readonly onOpen?: () => void };
  /** Holds the Compact button while a command is on its way to the Node. */
  readonly compactBusy?: boolean;
  /** The shell's buttons for the end of the header: the Sessions panel's openers. */
  readonly end?: ReactNode;
  /** The chip of the machine the Session runs on, after the name. */
  readonly machine?: ReactNode;
  readonly mark: HeaderMark;
  /** `Executor · Model · Effort`, muted after the name, in a header at least 900 px wide. */
  readonly meta?: string;
  /** The machine and executor marks that stand in for `meta` in a narrower header, with `meta` as their tooltip; absent hides the line below 900 px. */
  readonly metaMarks?: ReactNode;
  readonly name: string;
  /** Archives the Session, with Undo; absent shows no Archive button. */
  readonly onArchive?: () => void;
  /** Asks to compact the Session's context (its executor's `/compact`, confirmed over the composer); absent shows no Compact button. */
  readonly onCompact?: () => void;
  /**
   * Renames the Session: the name turns into a field on a click or F2.
   * `onFailed` puts the old name back when the Node refuses. Absent keeps
   * the name plain.
   */
  readonly onRename?: (title: string, onFailed: () => void) => void;
  /** Who is here now, before the buttons: the "Here now" strip of a Project chat or a Session. */
  readonly presence?: ReactNode;
  /** An Agent's scope, shown as a quiet tag. */
  readonly scope?: string;
  /** The Session's own buttons before Archive: Snooze. */
  readonly sessionActions?: ReactNode;
  /** The shell's buttons for the start of the header: the rail drawer's opener. */
  readonly start?: ReactNode;
};

/**
 * A header button's look, for a button another scope puts in the header:
 * 28 px under a mouse, 44 px where a finger presses it.
 */
export const HEADER_BUTTON = `inline-flex h-[var(--shell-header-btn)] w-[var(--shell-header-btn)] items-center justify-center rounded-md text-[oklch(var(--shell-text-secondary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] ${TOUCH_TARGET}`;

export const HEADER_ICON =
  "h-[var(--shell-header-icon)] w-[var(--shell-header-icon)]";
const BUTTON = HEADER_BUTTON;
const ICON = HEADER_ICON;

/**
 * The executor line. A header at least 900 px wide has room for the words; a
 * narrower one, down to 480 px, keeps the marks and moves the words into a
 * tooltip, so the title keeps its room. The header's own width decides, not
 * the window's: the docks narrow the pane.
 */
const MetaLine = ({
  marks,
  text,
}: {
  readonly marks?: ReactNode;
  readonly text: string;
}) => (
  <>
    <span className="hidden min-w-0 shrink-[100] truncate text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))] [@container(min-width:900px)]:inline">
      {text}
    </span>
    {marks === undefined ? null : (
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label={text}
              className="hidden h-6 shrink-0 items-center gap-x-1.5 rounded-[var(--radius-control)] px-1 outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] [@container(min-width:480px)_and_(max-width:899px)]:inline-flex"
              type="button"
            >
              {marks}
            </button>
          </TooltipTrigger>
          <TooltipContent className="font-[family-name:var(--shell-font-sans)]">
            {text}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )}
  </>
);

const NAME =
  "m-0 min-w-0 truncate text-[length:var(--shell-fs-body)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]";

/**
 * The name, and Rename where the page can: a click on the name or F2
 * (outside a field) turns it into a field, and the new name shows until
 * the Node's next read carries it.
 */
const Name = ({ name, onRename }: Pick<HeaderProps, "name" | "onRename">) => {
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<string>();
  if (pending !== undefined && pending === name) setPending(undefined);
  const renamable = onRename !== undefined;
  useEffect(
    () =>
      renamable
        ? onWindowKeyDown((event) => {
            if (event.key !== "F2" || event.defaultPrevented) return;
            if (
              event.isComposing ||
              activeLayer() !== undefined ||
              isTextField(event.target)
            )
              return;
            event.preventDefault();
            setEditing(true);
          })
        : undefined,
    [renamable],
  );
  const shown = pending ?? name;
  if (onRename === undefined)
    return (
      <h1 className={NAME} title={shown}>
        {shown}
      </h1>
    );
  if (editing)
    return (
      <NameField
        className={`${NAME} min-w-[12rem] flex-1`}
        name={shown}
        onDone={(title) => {
          setEditing(false);
          if (title === undefined) return;
          setPending(title);
          onRename(title, () => {
            setPending(undefined);
          });
        }}
      />
    );
  return (
    <h1 className={`${NAME} flex`}>
      <button
        aria-keyshortcuts="F2"
        aria-label={`Rename ${shown}`}
        className="min-w-0 truncate rounded-[var(--radius-control)] px-1 text-left outline-none [@media(pointer:coarse)]:min-h-11 hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
        onClick={() => {
          setEditing(true);
        }}
        title={`${shown} — click or F2 to rename`}
        type="button"
      >
        {shown}
      </button>
    </h1>
  );
};

/** The Session header's Archive. */
const ArchiveButton = ({ onArchive }: { readonly onArchive: () => void }) => (
  <button
    aria-label="Archive"
    className={BUTTON}
    onClick={onArchive}
    type="button"
  >
    <Archive aria-hidden="true" className={ICON} strokeWidth={1.5} />
  </button>
);

/**
 * The pane header: the Project's or Agent's initial, or a Session's executor
 * glyph, then the name, and the buttons on the right: an Agent's Profile,
 * a Session's Compact and Archive, and whatever the shell adds in `end`. The name keeps its
 * room first: every other part holds its size, and the executor line gives
 * way to marks when the header narrows.
 */
export const Header = ({
  agent,
  compactBusy = false,
  end,
  machine,
  mark,
  meta,
  metaMarks,
  name,
  onArchive,
  onCompact,
  onRename,
  presence,
  scope,
  sessionActions,
  start,
}: HeaderProps) => (
  <header className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-2 [container-type:inline-size] border-b border-[oklch(var(--shell-divider))] px-3 md:px-[var(--shell-header-pad-x)]">
    {start}
    <HeaderTile mark={mark} />
    <Name name={name} {...(onRename === undefined ? {} : { onRename })} />
    {scope === undefined ? null : (
      <span className="shrink-0 rounded-full border border-[oklch(var(--shell-divider))] px-2 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]">
        {scope}
      </span>
    )}
    {machine}
    {meta === undefined || meta === "" ? null : (
      <MetaLine marks={metaMarks} text={meta} />
    )}
    <div className="ml-auto flex shrink-0 items-center gap-x-0.5">
      {presence}
      {agent === undefined ? null : (
        <button
          aria-label="Agent profile"
          className={BUTTON}
          onClick={() => {
            agent.onOpen?.();
          }}
          type="button"
        >
          <UserRound aria-hidden="true" className={ICON} strokeWidth={1.5} />
        </button>
      )}
      {onCompact === undefined ? null : (
        <button
          aria-label="Compact context"
          className={`${BUTTON} disabled:opacity-50`}
          disabled={compactBusy}
          onClick={onCompact}
          title="Compact context"
          type="button"
        >
          <Shrink aria-hidden="true" className={ICON} strokeWidth={1.5} />
        </button>
      )}
      {sessionActions}
      {onArchive === undefined ? null : <ArchiveButton onArchive={onArchive} />}
      {end}
    </div>
  </header>
);
