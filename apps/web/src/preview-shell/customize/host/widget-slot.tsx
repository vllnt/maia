"use client";

import { cn } from "@vllnt/ui";

import type { SessionRow, SessionStatus } from "../..";
import { pathOf, sessionRouteOf, usePreviewStore } from "../../frame";
import type { Slot, Widget, WidgetSize } from "../document";
import { useCustomize } from "../use-customize";

import { isPlainClick, sessionRowsOf } from "./widget-rows";

/*
 * Literal class strings, so the Tailwind scanner sees every arbitrary value.
 * The window widths are the frame's own: a phone below 768 px, a tablet below
 * 1100 px, a desktop from there.
 */
const HIDDEN_AT: Readonly<Record<keyof WidgetSize, string>> = {
  desktop: "min-[1100px]:hidden",
  phone: "max-md:hidden",
  tablet: "md:max-[1099px]:hidden",
};

const VIEWPORTS = ["phone", "tablet", "desktop"] as const;

/** The classes that hide an element at each window width where the widget's size passes `matches`. */
const classesWhere = (
  size: WidgetSize,
  matches: (size: WidgetSize[keyof WidgetSize]) => boolean,
) =>
  VIEWPORTS.filter((viewport) => matches(size[viewport])).map(
    (viewport) => HIDDEN_AT[viewport],
  );

const STATUS_COLOR: Readonly<Record<SessionStatus, string>> = {
  done: "bg-[oklch(var(--status-done))]",
  failed: "bg-[oklch(var(--status-failed))]",
  idle: "bg-[oklch(var(--shell-rail-text-dim))]",
  "needs-you": "bg-[oklch(var(--status-needs-you))]",
  running: "bg-[oklch(var(--status-ring))]",
  unread: "bg-[oklch(var(--status-unread))]",
};

const DOT = "size-2 shrink-0 rounded-full";
const HEAD =
  "flex h-[var(--shell-rail-project-h)] items-center gap-x-[var(--shell-rail-icon-gap)] pl-[var(--shell-rail-row-pad-l)] pr-[var(--shell-rail-row-pad-r)]";
const ROW =
  "flex h-[var(--shell-rail-session-h)] w-full items-center gap-x-[var(--shell-rail-icon-gap)] rounded-[var(--shell-rail-row-radius)] pl-[var(--shell-rail-row-pad-l)] pr-[var(--shell-rail-row-pad-r)] text-left outline-none hover:bg-[oklch(var(--shell-rail-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";
const LABEL =
  "min-w-0 flex-1 truncate text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]";
const META =
  "shrink-0 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] tabular-nums text-[oklch(var(--shell-rail-text-dim))]";
const SLOT_ICON =
  "inline-flex h-[var(--shell-rail-project-icon)] w-[var(--shell-rail-project-icon)] shrink-0 items-center justify-center";

const Dot = ({ status }: { readonly status: SessionStatus }) => (
  <span className={SLOT_ICON}>
    <span aria-hidden="true" className={cn(DOT, STATUS_COLOR[status])} />
  </span>
);

/** Opens a path the shell's way, with no page load. */
type Open = (path: string) => void;

/**
 * One Session of a list widget: a link to the Session where the page can
 * name one. A plain click goes through `onOpen`, so the shell stays loaded;
 * a click with a modifier or another button stays the browser's (a new tab).
 */
const SessionLine = ({
  href,
  onOpen,
  row,
}: {
  readonly href?: string;
  readonly onOpen?: Open;
  readonly row: SessionRow;
}) => {
  const body = (
    <>
      <Dot status={row.status} />
      <span className={cn(LABEL, "text-[oklch(var(--shell-rail-text))]")}>
        {row.title}
      </span>
    </>
  );
  return href === undefined ? (
    <span className={ROW}>{body}</span>
  ) : (
    <a
      className={ROW}
      href={href}
      onClick={(event) => {
        if (onOpen === undefined || !isPlainClick(event)) return;
        event.preventDefault();
        onOpen(href);
      }}
      title={row.statusLine}
    >
      {body}
    </a>
  );
};

/**
 * The Sessions widget: its title and count on one row, and under it (in a
 * list view, at a tile size) the first Sessions. It reads and never writes:
 * a row opens the Session it names and does nothing else.
 */
const SessionsWidget = ({
  onOpen,
  widget,
}: {
  readonly onOpen?: Open;
  readonly widget: Widget;
}) => {
  const { data, route } = usePreviewStore();
  const rows = sessionRowsOf(data, widget.data);
  const [lead = "idle"] = widget.data.status ?? [];
  const listed =
    widget.view.kind === "list" ? rows.slice(0, widget.view.max) : [];
  return (
    <section
      aria-label={widget.title}
      className={cn(
        "rounded-[var(--shell-rail-row-radius)]",
        classesWhere(widget.size, (size) => size === "hidden"),
      )}
      data-widget={widget.id}
    >
      <div className={HEAD}>
        <Dot status={lead} />
        <h3
          className={cn(
            LABEL,
            "font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]",
          )}
        >
          {widget.title}
        </h3>
        <span aria-label={`${String(rows.length)} Sessions`} className={META}>
          {rows.length}
        </span>
      </div>
      {listed.length === 0 ? null : (
        <ul
          className={cn(
            // A line keeps the head row alone; the rows show at a tile size.
            classesWhere(widget.size, (size) => size !== "tile"),
          )}
        >
          {listed.map((row) => {
            const next = sessionRouteOf(data, route, row.id);
            return (
              <li key={row.id}>
                <SessionLine
                  row={row}
                  {...(next === undefined ? {} : { href: pathOf(next) })}
                  {...(onOpen === undefined ? {} : { onOpen })}
                />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};

/**
 * One named place of the shell and the widgets a person put there, in the
 * document's order. Empty (the default) renders nothing, so a frame with no
 * widget stays the frame a person knew.
 */
export const WidgetSlot = ({
  onOpen,
  slot,
}: {
  /** The frame's navigation; absent, a row is a plain link. */
  readonly onOpen?: Open;
  readonly slot: Slot;
}) => {
  const { config } = useCustomize();
  const widgets = config.widgets.filter((widget) => widget.slot === slot);
  if (widgets.length === 0) return null;
  return (
    <div className="flex flex-col gap-y-1 py-1" data-widget-slot={slot}>
      {widgets.map((widget) => (
        <SessionsWidget
          key={widget.id}
          widget={widget}
          {...(onOpen === undefined ? {} : { onOpen })}
        />
      ))}
    </div>
  );
};
