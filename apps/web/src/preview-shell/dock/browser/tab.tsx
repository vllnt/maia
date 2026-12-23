"use client";

import { type KeyboardEvent, type PointerEvent, useRef } from "react";

import {
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@vllnt/ui";
import { X } from "lucide-react";

import { TOUCH_TARGET } from "../../../rows";
import { paneActionsOf } from "../layout";
import { PANE_INFO, type TabStatus } from "../layout";
import { closePane, type DockId, isPinned, type PaneKind } from "../layout";
import { StatusGlyph } from "../panes";

import { afterPaint, elementAt, focusById, tabIdOf } from "./browser";
import { dropIndexOf, isDrag, tabKeyOf } from "./drag";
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
export const useTabDrag = () => {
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

export const Tab = (props: TabProps) => {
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
