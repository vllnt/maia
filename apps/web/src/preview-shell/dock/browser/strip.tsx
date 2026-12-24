"use client";

import { useEffect, useRef, useState } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { ChevronsRight } from "lucide-react";

import { TOUCH_TARGET } from "../../../rows";
import type { PanelTools } from "../layout";
import { PANE_INFO, statusWidthOf, tabStatusOf } from "../layout";
import { type DockId, isPinned, type PaneKind } from "../layout";

import { observeWidth } from "./browser";
import { stripFitOf, tabIconWidthOf, tabWidthOf } from "./drag";
import { useDock } from "./host";
import { Tab, useTabDrag } from "./tabs";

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
