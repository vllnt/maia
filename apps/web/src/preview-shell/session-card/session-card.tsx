"use client";

import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useRef,
  useState,
} from "react";

import { cn, HoverCard, HoverCardContent, HoverCardTrigger } from "@vllnt/ui";
import { GitPullRequestDraft } from "lucide-react";

import { usePreviewStore } from "../frame";
import { useNodeSwitch } from "../node-switch";
import { PR_STATE_GLYPH, PR_STATE_TONE, useRowPullRequests } from "../review";

import {
  cardNodeOf,
  type CardPullRequest,
  type CardPullRequestState,
  projectNameOf,
  type SessionCard,
  sessionCardOf,
} from "./card";
import { type Point, usePointAnchor } from "./point-anchor";

import type { SessionRow } from "..";

const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

const GLYPH = { ...PR_STATE_GLYPH, draft: GitPullRequestDraft } as const;
const TONE = {
  ...PR_STATE_TONE,
  draft: "text-[oklch(var(--shell-text-muted))]",
} as const;
const STATE_NAME = {
  closed: "Closed",
  draft: "Draft",
  merged: "Merged",
  open: "Open",
} as const satisfies Record<CardPullRequestState, string>;

/** Whether the browser's context menu came from a long press on a touch screen. */
export const isLongPress = (event: Event): boolean =>
  "pointerType" in event && event.pointerType === "touch";

/** A labelled fact of a list (`dl`); none without a value. */
export const Fact = ({
  label,
  value,
}: {
  readonly label: string;
  readonly value?: string;
}) =>
  value === undefined ? null : (
    <>
      <dt className="text-[oklch(var(--shell-text-muted))]">{label}</dt>
      <dd className="min-w-0 truncate" title={value}>
        {value}
      </dd>
    </>
  );

/** A pull request's link: its state, number and title, then what the caller adds, such as its checks. */
export const PullRequestLine = ({
  children,
  pr,
}: {
  readonly children?: ReactNode;
  readonly pr: CardPullRequest;
}) => {
  const Glyph = pr.state === undefined ? undefined : GLYPH[pr.state];
  return (
    <li>
      <a
        className="flex min-w-0 items-center gap-x-1.5 rounded-[var(--radius-control)] px-1 py-0.5 outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]"
        href={pr.url}
        rel="noreferrer"
        target="_blank"
      >
        {Glyph === undefined || pr.state === undefined ? null : (
          <Glyph
            aria-label={STATE_NAME[pr.state]}
            className={cn("size-3.5 shrink-0", TONE[pr.state])}
            role="img"
            strokeWidth={1.75}
          />
        )}
        <span className="shrink-0 tabular-nums text-[oklch(var(--shell-text-primary))]">
          #{pr.number}
        </span>
        {pr.title === undefined ? null : (
          <span className="min-w-0 truncate" title={pr.title}>
            {pr.title}
          </span>
        )}
        {children}
      </a>
    </li>
  );
};

/**
 * A Session's card: its title and status, then the Project, the Node, the
 * harness and model and the last activity, then its linked pull requests
 * under a line. A line the page has not read stays out.
 */
export const SessionCardView = ({ card }: { readonly card: SessionCard }) => (
  <div
    className={cn("flex min-w-0 flex-col gap-y-2", META)}
    data-session-card=""
  >
    <div className="flex min-w-0 items-start justify-between gap-x-3">
      <p className="line-clamp-2 min-w-0 break-words text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]">
        {card.title}
      </p>
      <span className="shrink-0 pt-px">{card.status}</span>
    </div>
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
      <Fact label="Project" value={card.project} />
      <Fact label="Node" value={card.node} />
      <Fact label="Harness" value={card.harness} />
      <Fact label="Model" value={card.model} />
      <Fact label="Tools" value={card.tools} />
      <Fact label="MCP servers" value={card.mcpServers} />
      <Fact label="Active" value={card.activity} />
    </dl>
    {card.pullRequests.length === 0 ? null : (
      <>
        <hr className="border-[oklch(var(--shell-divider))]" />
        <ul aria-label="Pull requests" className="flex flex-col">
          {card.pullRequests.map((pr) => (
            <PullRequestLine
              key={`${pr.repository}#${String(pr.number)}`}
              pr={pr}
            />
          ))}
        </ul>
      </>
    )}
  </div>
);

/**
 * The name the Node gives its host (`node.status`), for the cards under it.
 * A card that needs the name watches while it shows, so the page reads the
 * Node while one does, and not otherwise.
 */
export type CardNode = {
  readonly hostName?: string;
  /** Starts watching the name; the returned function stops. */
  readonly watch: () => () => void;
};

const CardNodeContext = createContext<CardNode | undefined>(undefined);

/** Gives every Session card under it the Node's host name. */
export const SessionCardNodeProvider = ({
  children,
  value,
}: {
  readonly children: ReactNode;
  readonly value: CardNode;
}) => <CardNodeContext value={value}>{children}</CardNodeContext>;

/** The name of the Node the page reads (`cardNodeOf`), watched while the caller shows; the card and the Session tab share it. */
export const useNodeName = (): string | undefined => {
  const shellLabel = useNodeSwitch()?.current.label;
  const cardNode = use(CardNodeContext);
  // The shell names its own Node; a page without that name reads the Node's.
  const watch = shellLabel === undefined ? cardNode?.watch : undefined;
  useEffect(() => watch?.(), [watch]);
  return cardNodeOf(shellLabel, cardNode?.hostName);
};

/** The card's content while open: the Session's pull requests stay watched as long as it shows. */
const LiveCard = ({ session }: { readonly session: SessionRow }) => {
  const { data } = usePreviewStore();
  const pullRequests = useRowPullRequests([session.id])?.get(session.id);
  const { mcpServers, model, tools } = data.pickers?.[session.id] ?? {};
  const node = useNodeName();
  const project = projectNameOf(data.projects, session.id);
  return (
    <SessionCardView
      card={sessionCardOf({
        ...(model === undefined ? {} : { model }),
        ...(mcpServers === undefined ? {} : { mcpServers }),
        ...(tools === undefined ? {} : { tools }),
        ...(node === undefined ? {} : { node }),
        ...(project === undefined ? {} : { project }),
        ...(pullRequests === undefined ? {} : { pullRequests }),
        session,
      })}
    />
  );
};

/**
 * Shows a Session's card by the row it wraps: after a short hover, next to
 * where the pointer rests; on focus from the keyboard or a long press on a
 * touch screen, under the row. A right-click or a press on the row closes
 * it and keeps it closed until the pointer leaves the row, so it never
 * covers the row's menu. Every Session list wraps its rows in it, so each
 * shows the same card.
 */
export const SessionHoverCard = ({
  children,
  session,
}: {
  readonly children: ReactNode;
  readonly session: SessionRow;
}) => {
  const [open, setOpen] = useState(false);
  const [point, setPoint] = useState<Point>();
  // Where the pointer is over the row: read when the card opens, so moving never re-renders the row.
  const pointer = useRef<Point>(undefined);
  // The person acted on the row (its menu, a click): the hover gives way until the pointer leaves.
  const quiet = useRef(false);
  const at = usePointAnchor(point);
  const giveWay = () => {
    quiet.current = true;
    setOpen(false);
  };
  return (
    <HoverCard
      closeDelay={150}
      onOpenChange={(next) => {
        if (next && quiet.current) return;
        if (next) setPoint(pointer.current);
        setOpen(next);
      }}
      open={open}
      openDelay={500}
    >
      <HoverCardTrigger asChild>
        <div
          className="[-webkit-touch-callout:none]"
          data-session-card-trigger={session.id}
          onContextMenu={(event) => {
            if (!isLongPress(event.nativeEvent)) {
              giveWay();
              return;
            }
            event.preventDefault();
            setPoint(undefined);
            setOpen(true);
          }}
          onPointerDown={(event) => {
            if (event.pointerType !== "touch") giveWay();
          }}
          onPointerLeave={() => {
            pointer.current = undefined;
            quiet.current = false;
          }}
          onPointerMove={(event) => {
            if (event.pointerType === "touch") return;
            pointer.current = { x: event.clientX, y: event.clientY };
          }}
        >
          {children}
        </div>
      </HoverCardTrigger>
      <HoverCardContent
        align="start"
        aria-label={`About ${session.title}`}
        className="w-72 max-w-[calc(100vw-2rem)] rounded-[var(--radius-surface)] border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] p-3"
        collisionPadding={8}
        // Below and right of the pointer, clear of it; the placement flips the card above near the bottom.
        {...(at.anchor === undefined
          ? {}
          : { alignOffset: 12, anchor: at.anchor, sideOffset: 12 })}
      >
        <LiveCard session={session} />
      </HoverCardContent>
      {at.mark}
    </HoverCard>
  );
};
