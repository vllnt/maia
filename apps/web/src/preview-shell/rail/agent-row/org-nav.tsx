import { cn } from "@vllnt/ui";
import { Bot, Inbox, ListTodo, Repeat, SquarePen } from "lucide-react";
import type { ReactNode } from "react";

import { ActiveExtension, BOARD_EXTENSION } from "../../../extensions";
import type { AgentRow, PreviewData, RoutineRow } from "../..";
import { useRailActions } from "../state";
import { RailItem, type RailNav } from "../state";
import { handleRailKey } from "../state";
import { ProjectMarkView } from "../state";
import { agentsNeedingYouOf } from "../state";
import {
  ICON,
  ICON_SLOT,
  LABEL,
  META,
  ROW_BASE,
  ROW_TALL,
  TEXT_RAIL,
  TEXT_STRONG,
} from "../state";

const NAME = cn(LABEL, "font-[var(--shell-fw-medium)]", TEXT_STRONG);

/** A key hint at a row's right end: `⌘N`, `G I`. */
const KEY_HINT = cn(META, "font-[family-name:var(--shell-font-sans)]");

/** The Inbox's unread count: a small badge in the design system's info pair, which reads in both themes. */
const UNREAD_BADGE =
  "inline-flex h-[var(--shell-rail-mark-badge)] min-w-[var(--shell-rail-mark-badge)] shrink-0 items-center justify-center rounded-full bg-info px-1 text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] leading-none tabular-nums text-info-foreground";

/** A 14 px glyph in the 18 px slot at x 10. */
const Glyph = ({ children }: { readonly children: ReactNode }) => (
  <span className={cn(ICON_SLOT, TEXT_RAIL)}>{children}</span>
);

/** New Session: opens the launcher at its New Session step (No Project, then the Projects). */
const NewSessionRow = () => {
  const { newSessionHint = "N", onNewSession } = useRailActions();
  return (
    <button
      className={cn(ROW_BASE, ROW_TALL)}
      data-rail-row=""
      onClick={onNewSession}
      onKeyDown={handleRailKey}
      type="button"
    >
      <Glyph>
        <SquarePen aria-hidden="true" className={ICON} strokeWidth={1.5} />
      </Glyph>
      <span className={NAME}>New Session</span>
      <kbd className={KEY_HINT}>{newSessionHint}</kbd>
    </button>
  );
};

/** Inbox: its unread count in the status blue, and the `G I` hint. */
const InboxRow = ({ nav }: { readonly nav: RailNav }) => {
  const { inboxUnread = 0 } = useRailActions();
  return (
    <RailItem
      className={ROW_TALL}
      nav={nav}
      target={{ kind: "inbox" }}
      title="Inbox (G I)"
    >
      <Glyph>
        <Inbox aria-hidden="true" className={ICON} strokeWidth={1.5} />
      </Glyph>
      <span className={NAME}>Inbox</span>
      <kbd aria-label="G then I" className={KEY_HINT}>
        G I
      </kbd>
      {inboxUnread > 0 ? (
        <span
          aria-label={`${inboxUnread} unread`}
          className={UNREAD_BADGE}
          data-count="inbox"
          role="img"
        >
          {inboxUnread}
        </span>
      ) : null}
    </RailItem>
  );
};

/** A list's count: what the page read, with a "+" when the Node holds more past it ("1000+"). */
export const countOf = (read: number, more: boolean): string =>
  more ? `${String(read)}+` : String(read);

/** Agents: a yellow count while some wait on the person, else the total. */
const AgentsRow = ({
  agents,
  more,
  nav,
}: {
  readonly agents: readonly AgentRow[];
  readonly more: boolean;
  readonly nav: RailNav;
}) => {
  const waiting = agentsNeedingYouOf(agents);
  return (
    <RailItem className={ROW_TALL} nav={nav} target={{ kind: "agents" }}>
      <Glyph>
        <Bot aria-hidden="true" className={ICON} strokeWidth={1.5} />
      </Glyph>
      <span className={NAME}>Agents</span>
      {waiting > 0 ? (
        <ProjectMarkView mark={{ count: waiting, kind: "badge" }} />
      ) : (
        <span className={META}>{countOf(agents.length, more)}</span>
      )}
    </RailItem>
  );
};

/** The organisation rows a frame may reorder or leave out; New Session always leads. */
export type OrgSection = "agents" | "goals" | "inbox" | "routines";

const ORG_SECTIONS: readonly OrgSection[] = [
  "inbox",
  "goals",
  "agents",
  "routines",
];

type OrgNavProps = {
  readonly agents?: readonly AgentRow[];
  /** Kept for the frames that still pass it; the Assistant lists on the Agents page. */
  readonly assistant?: AgentRow;
  /** The lists the Node holds more of than the page read. */
  readonly more?: PreviewData["more"];
  readonly nav: RailNav;
  readonly routines?: readonly RoutineRow[];
  /** The rows after New Session, in order; absent shows them all in the default order. */
  readonly sections?: readonly OrgSection[];
};

/** One organisation row, or nothing where the frame has no data for it. */
const OrgRow = ({
  agents,
  more,
  nav,
  routines,
  section,
}: OrgNavProps & { readonly section: OrgSection }) => {
  switch (section) {
    case "agents":
      return agents === undefined ? null : (
        <li>
          <AgentsRow agents={agents} more={more?.agents === true} nav={nav} />
        </li>
      );
    case "goals":
      return (
        <ActiveExtension id={BOARD_EXTENSION}>
          <li>
            <RailItem className={ROW_TALL} nav={nav} target={{ kind: "goals" }}>
              <Glyph>
                <ListTodo
                  aria-hidden="true"
                  className={ICON}
                  strokeWidth={1.5}
                />
              </Glyph>
              <span className={NAME}>Tasks</span>
            </RailItem>
          </li>
        </ActiveExtension>
      );
    case "inbox":
      return (
        <li>
          <InboxRow nav={nav} />
        </li>
      );
    case "routines":
      return routines === undefined ? null : (
        <li>
          <RailItem
            className={ROW_TALL}
            nav={nav}
            target={{ kind: "routines" }}
          >
            <Glyph>
              <Repeat aria-hidden="true" className={ICON} strokeWidth={1.5} />
            </Glyph>
            <span className={NAME}>Routines</span>
            <span className={META}>
              {countOf(routines.length, more?.routines === true)}
            </span>
          </RailItem>
        </li>
      );
  }
};

/**
 * The organisation's rows, 33 px each: New Session (opens the launcher's
 * Project step), then Inbox, Tasks, Agents and Routines (the total) in the
 * order the frame gives. The Workspace's Assistant lists with the other
 * Agents on the Agents page.
 */
export const OrgNav = ({ sections = ORG_SECTIONS, ...props }: OrgNavProps) => (
  <ul aria-label="Workspace pages">
    <li>
      <NewSessionRow />
    </li>
    {sections.map((section) => (
      <OrgRow key={section} {...props} section={section} />
    ))}
  </ul>
);
