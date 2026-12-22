"use client";

import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { ChevronsRight, X } from "lucide-react";

import { TOUCH_TARGET } from "../../../rows";
import type { PanelTools } from "../layout";
import { paneActionsOf } from "../layout";
import {
  PANE_INFO,
  statusWidthOf,
  type TabStatus,
  tabStatusOf,
} from "../layout";
import { closePane, type DockId, isPinned, type PaneKind } from "../layout";
import { StatusGlyph } from "../panes";

import {
  afterPaint,
  elementAt,
  focusById,
  observeWidth,
  tabIdOf,
} from "./browser";
import {
  dropIndexOf,
  isDrag,
  stripFitOf,
  tabIconWidthOf,
  tabKeyOf,
  tabWidthOf,
} from "./drag";
import { type DragState, useDock } from "./host";

export const panelIdOf = (dock: DockId) => `dock-panel-${dock}`;

const STRIP = "data-dock-strip";

/** Where a tab dropped at a viewport point lands: a dock strip, the index, and the marker's x. */
const placeAt = (x: number, y: number): DragState["over"] => {
  const strip = elementAt(x, y)?.closest<HTMLElement>(`[${STRIP}]`);
  const dock = strip?.getAttribute(STRIP);
  if (strip == undefined || (dock !== "right" && dock !== "bottom"))
    return undefined;
  const tabs = [...strip.querySelectorAll<HTMLElement>("[data-dock-tab]")];
  const rects = tabs.map((tab) => tab.getBoundingClientRect());
  const slot = dropIndexOf(
    rects.map((rect) => rect.left + rect.width / 2),
    x,
  );
  // Overflow hides some tabs, so a slot among the shown ones maps to the full list.
  const indexOf = (tab?: HTMLElement) =>
    Number(tab?.dataset.dockIndex ?? Number.NaN);
  const before = indexOf(tabs[slot]);
  const index = Number.isNaN(before) ? indexOf(tabs.at(-1)) + 1 || 0 : before;
  const origin = strip.getBoundingClientRect().left;
  const edge = rects[slot]?.left ?? rects.at(-1)?.right ?? origin + 4;
  return { dock, index, x: edge - origin };
};

type Press = {
  dragging: boolean;
  readonly pane: PaneKind;
  readonly x: number;
  readonly y: number;
};

/** Pointer handlers that turn a press on a tab into a drag to either dock's strip. */
const useTabDrag = () => {
  const { drag, move, setDrag } = useDock();
  const press = useRef<Press | undefined>(undefined);
  const dragged = useRef(false);
  const end = () => {
    press.current = undefined;
    setDrag();
  };
  return {
    /** A click right after a drag is the drop, not a tab pick. */
    consumeDrag: () => {
      const was = dragged.current;
      dragged.current = false;
      return was;
    },
    handlePointerCancel: end,
    handlePointerDown: (event: PointerEvent<HTMLElement>, pane: PaneKind) => {
      if (event.button !== 0 || event.pointerType === "touch") return;
      press.current = {
        dragging: false,
        pane,
        x: event.clientX,
        y: event.clientY,
      };
    },
    handlePointerMove: (event: PointerEvent<HTMLElement>) => {
      const current = press.current;
      if (current === undefined) return;
      if (!current.dragging) {
        if (!isDrag(event.clientX - current.x, event.clientY - current.y))
          return;
        current.dragging = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      const over = placeAt(event.clientX, event.clientY);
      setDrag(
        over === undefined
          ? { pane: current.pane }
          : { over, pane: current.pane },
      );
    },
    handlePointerUp: () => {
      const current = press.current;
      if (current?.dragging === true) {
        dragged.current = true;
        if (drag?.over !== undefined)
          move(current.pane, { dock: drag.over.dock, index: drag.over.index });
      }
      end();
    },
  };
};

type TabDrag = ReturnType<typeof useTabDrag>;

/** A tab's right-click menu: the same actions as the dock's "more" menu. */
const TabMenu = ({ pane }: { readonly pane: PaneKind }) => {
  const api = useDock();
  return (
    <ContextMenuContent>
      {paneActionsOf(api.layout, pane).map((action) => (
        <div key={action.id}>
          {action.id === "close" ? <ContextMenuSeparator /> : null}
          <ContextMenuItem
            disabled={action.disabled}
            onSelect={() => {
              api.apply(action.apply);
            }}
          >
            {action.label}
          </ContextMenuItem>
        </div>
      ))}
    </ContextMenuContent>
  );
};

const STATUS_TONE: Readonly<Record<string, string>> = {
  failed: "bg-[oklch(var(--status-failed))]",
  passed: "bg-[oklch(var(--status-done))]",
  pending: "bg-[oklch(var(--status-needs-you))]",
  skipped: "bg-[oklch(var(--shell-text-muted))]",
};

/** The status beside a tab's label: counts, a state word, a check dot or the motion of a live run. */
const StatusMark = ({ status }: { readonly status: TabStatus }) => {
  if (
    status.kind === "dot" &&
    (status.status === "pending" || status.status === "running")
  )
    return <StatusGlyph status={status.status} />;
  if (status.kind === "dot")
    return (
      <span
        className={cn(
          "h-1.5 w-1.5 shrink-0 rounded-full",
          STATUS_TONE[status.status],
        )}
      >
        <span className="sr-only">, {status.status}</span>
      </span>
    );
  if (status.kind === "state")
    return (
      <span className="rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-1 text-[11px] font-[var(--shell-fw-medium)] leading-4 text-[oklch(var(--shell-text-secondary))]">
        {status.label}
      </span>
    );
  return (
    <span className="font-mono text-[11px] font-normal tabular-nums">
      <span className="text-[oklch(var(--status-done))]">+{status.plus}</span>{" "}
      <span className="text-[oklch(var(--status-failed))]">
        −{status.minus}
      </span>
    </span>
  );
};

type TabProps = {
  readonly active: boolean;
  /** Whether an inactive tab shows its icon alone; its label stays its name. */
  readonly compact: boolean;
  readonly dock: DockId;
  readonly drag: TabDrag;
  readonly index: number;
  readonly pane: PaneKind;
  readonly panes: readonly PaneKind[];
  readonly status?: TabStatus;
};

const focusAfter = (id: string) => {
  afterPaint(() => {
    focusById(id);
  });
};

const closeTabWithFocus = (
  dock: DockId,
  pane: PaneKind,
  api: ReturnType<typeof useDock>,
) => {
  const next = closePane(api.layout, pane);
  if (next === api.layout) return;
  api.close(pane);
  const active = next[dock].active;
  focusAfter(active === undefined ? "preview-topbar" : tabIdOf(active));
};

/** The keys of a focused tab: move between tabs, move the tab, close it. */
const useTabKeys = ({
  dock,
  index,
  pane,
  panes,
}: Omit<TabProps, "active" | "drag" | "status">) => {
  const api = useDock();
  return (event: KeyboardEvent<HTMLButtonElement>) => {
    const key = tabKeyOf(event.key, event, { count: panes.length, index });
    if (key.kind === "none") return;
    event.preventDefault();
    if (key.kind === "close") {
      closeTabWithFocus(dock, pane, api);
      return;
    }
    if (key.kind === "reorder") {
      api.move(pane, { dock, index: key.index });
      focusAfter(tabIdOf(pane));
      return;
    }
    const target = panes[key.index];
    if (target === undefined) return;
    api.open(target);
    focusAfter(tabIdOf(target));
  };
};

/** The x after a tab's label; out of the tab order, Delete or Backspace on the tab does the same. */
const CloseButton = ({
  dock,
  label,
  pane,
}: {
  readonly dock: DockId;
  readonly label: string;
  readonly pane: PaneKind;
}) => {
  const api = useDock();
  return (
    <button
      aria-hidden="true"
      className={`mr-1 flex h-5 w-5 items-center justify-center rounded-[var(--radius-control)] text-[oklch(var(--shell-text-muted))] opacity-60 hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))] hover:opacity-100 group-hover:opacity-100 ${TOUCH_TARGET}`}
      onClick={() => {
        closeTabWithFocus(dock, pane, api);
      }}
      tabIndex={-1}
      title={`Close ${label}`}
      type="button"
    >
      <X aria-hidden="true" className="h-3 w-3" strokeWidth={1.75} />
    </button>
  );
};

const Tab = (props: TabProps) => {
  const { active, compact, dock, drag, index, pane, status } = props;
  const api = useDock();
  const handleKeyDown = useTabKeys(props);
  const { icon: Icon, label } = PANE_INFO[pane];
  const closable = !isPinned(pane);
  return (
    <div
      className={cn(
        "group flex h-7 shrink-0 items-center rounded-[var(--radius-control)] [@media(pointer:coarse)]:h-11",
        api.drag?.pane === pane ? "opacity-40" : undefined,
      )}
      data-dock-index={index}
      data-dock-tab=""
      role="presentation"
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button
            aria-controls={panelIdOf(dock)}
            aria-selected={active}
            className={cn(
              "flex h-7 select-none items-center gap-x-2 rounded-[var(--radius-control)] px-2 text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]",
              TOUCH_TARGET,
              active
                ? "font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]"
                : "font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-secondary))] hover:text-[oklch(var(--shell-text-primary))]",
              closable ? "pr-1" : undefined,
            )}
            id={tabIdOf(pane)}
            onClick={() => {
              if (!drag.consumeDrag()) api.open(pane);
            }}
            onKeyDown={handleKeyDown}
            onPointerCancel={drag.handlePointerCancel}
            onPointerDown={(event) => {
              drag.handlePointerDown(event, pane);
            }}
            onPointerMove={drag.handlePointerMove}
            onPointerUp={drag.handlePointerUp}
            role="tab"
            tabIndex={active ? 0 : -1}
            title={compact && !active ? label : undefined}
            type="button"
          >
            <Icon
              aria-hidden="true"
              className={cn(
                "h-[var(--shell-header-icon)] w-[var(--shell-header-icon)] shrink-0",
                active
                  ? "text-[oklch(var(--shell-text-primary))]"
                  : "text-[oklch(var(--shell-text-secondary))]",
              )}
              strokeWidth={1.5}
            />
            {compact && !active ? (
              <span className="sr-only">{label}</span>
            ) : (
              label
            )}
            {status === undefined ? null : <StatusMark status={status} />}
          </button>
        </ContextMenuTrigger>
        <TabMenu pane={pane} />
      </ContextMenu>
      {closable ? <CloseButton dock={dock} label={label} pane={pane} /> : null}
    </div>
  );
};

/** The tabs that did not fit, behind one button at the strip's end. */
const OverflowMenu = ({ panes }: { readonly panes: readonly PaneKind[] }) => {
  const api = useDock();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={`${String(panes.length)} more tabs`}
          className={`h-7 w-7 shrink-0 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))] ${TOUCH_TARGET}`}
          size="icon"
          type="button"
          variant="ghost"
        >
          <ChevronsRight
            aria-hidden="true"
            className="h-3.5 w-3.5"
            strokeWidth={1.5}
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {panes.map((pane) => {
          const { icon: Icon, label } = PANE_INFO[pane];
          return (
            <DropdownMenuItem
              key={pane}
              onSelect={() => {
                api.open(pane);
              }}
            >
              <Icon
                aria-hidden="true"
                className="mr-2 h-3.5 w-3.5"
                strokeWidth={1.5}
              />
              {label}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** The strip's width, followed while it resizes; infinite until measured, so server HTML shows every tab. */
const useWidth = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
  useEffect(() => {
    const element = ref.current;
    return element === null ? undefined : observeWidth(element, setWidth);
  }, []);
  return [ref, width] as const;
};

/** Each tab's width with its label, and the inactive ones' with their icon alone. */
const widthsOf = (
  panes: readonly PaneKind[],
  tools: PanelTools | undefined,
  active: number,
) => {
  const statusOf = (pane: PaneKind) => statusWidthOf(tabStatusOf(pane, tools));
  const full = panes.map(
    (pane) =>
      tabWidthOf(PANE_INFO[pane].label, !isPinned(pane)) + statusOf(pane),
  );
  return {
    compact: panes.map((pane, index) =>
      index === active
        ? (full[index] ?? 0)
        : tabIconWidthOf(!isPinned(pane)) + statusOf(pane),
    ),
    full,
  };
};

/**
 * A dock's tabs, in the reference header's look (icon and label). Drag a tab
 * with the mouse onto either dock's strip to move or reorder it;
 * right-click, Shift+F10 or the menu key opens its actions; the arrows move
 * between tabs, Alt+Shift with an arrow moves the tab, Delete closes it.
 * When they do not all fit, the inactive tabs show their icon alone; what
 * still does not fit goes behind a "more" button. The active one always shows.
 */
export const DockTabs = ({
  dock,
  tools,
}: {
  readonly dock: DockId;
  readonly tools?: PanelTools;
}) => {
  const api = useDock();
  const drag = useTabDrag();
  const [ref, width] = useWidth();
  const { active, panes } = api.layout[dock];
  const activeIndex = active === undefined ? -1 : panes.indexOf(active);
  const fit = stripFitOf(
    widthsOf(panes, tools, activeIndex),
    width,
    activeIndex,
  );
  const shown = fit.shown.flatMap((index) => panes[index] ?? []);
  const hidden = fit.hidden.flatMap((index) => panes[index] ?? []);
  const over = api.drag?.over?.dock === dock ? api.drag.over : undefined;
  return (
    <div className="flex h-full min-w-0 flex-1 items-center gap-x-1" ref={ref}>
      <div
        aria-label={`${dock === "right" ? "Right" : "Bottom"} panel tabs`}
        aria-orientation="horizontal"
        className={cn(
          "relative flex h-full min-w-0 items-center gap-x-1 overflow-hidden",
          over === undefined
            ? undefined
            : "rounded-[var(--radius-control)] bg-[oklch(var(--shell-row-hover))] ring-1 ring-inset ring-[oklch(var(--shell-text-primary))]",
        )}
        data-dock-strip={dock}
        role="tablist"
      >
        {shown.map((pane) => (
          <Tab
            active={pane === active}
            compact={fit.compact}
            dock={dock}
            drag={drag}
            index={panes.indexOf(pane)}
            key={pane}
            pane={pane}
            panes={panes}
            status={tabStatusOf(pane, tools)}
          />
        ))}
        {over === undefined ? null : (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-2 w-0.5 rounded-full bg-[oklch(var(--shell-text-primary))]"
            style={{ left: over.x - 1 }}
          />
        )}
      </div>
      {hidden.length === 0 ? null : <OverflowMenu panes={hidden} />}
    </div>
  );
};
