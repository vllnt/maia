import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@vllnt/ui";
import { Archive, UserRound } from "lucide-react";
import type { ReactNode } from "react";

import { type HeaderMark, HeaderTile } from "./marks";

export type HeaderProps = {
  /** Set for an Agent's chat: adds a Profile button that stays inert until `onOpen` arrives. */
  readonly agent?: { readonly onOpen?: () => void };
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
  /** Who is here now, before the buttons: the "Here now" strip of a Project chat or a Session. */
  readonly presence?: ReactNode;
  /** An Agent's scope, shown as a quiet tag. */
  readonly scope?: string;
  /** The shell's buttons for the start of the header: the rail drawer's opener. */
  readonly start?: ReactNode;
};

const BUTTON =
  "inline-flex h-[var(--shell-header-btn)] w-[var(--shell-header-btn)] items-center justify-center rounded-md text-[oklch(var(--shell-text-secondary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

const ICON = "h-[var(--shell-header-icon)] w-[var(--shell-header-icon)]";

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

/**
 * The pane header: the Project's or Agent's initial, or a Session's executor
 * glyph, then the name, and the buttons on the right: an Agent's Profile,
 * a Session's Archive and whatever the shell adds in `end`. The name keeps its
 * room first: every other part holds its size, and the executor line gives
 * way to marks when the header narrows.
 */
export const Header = ({
  agent,
  end,
  machine,
  mark,
  meta,
  metaMarks,
  name,
  onArchive,
  presence,
  scope,
  start,
}: HeaderProps) => (
  <header className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-2 [container-type:inline-size] border-b border-[oklch(var(--shell-divider))] px-3 md:px-[var(--shell-header-pad-x)]">
    {start}
    <HeaderTile mark={mark} />
    <h1
      className="m-0 min-w-0 truncate text-[length:var(--shell-fs-body)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]"
      title={name}
    >
      {name}
    </h1>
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
      {onArchive === undefined ? null : (
        <button
          aria-label="Archive"
          className={BUTTON}
          onClick={onArchive}
          type="button"
        >
          <Archive aria-hidden="true" className={ICON} strokeWidth={1.5} />
        </button>
      )}
      {end}
    </div>
  </header>
);
