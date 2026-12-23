"use client";

import { type ReactNode, useState } from "react";

import { cn, Sheet, SheetContent, SheetTitle, SheetTrigger } from "@vllnt/ui";
import { Plus, Settings } from "lucide-react";

import type { Workspace } from "../..";
import { ShellLink } from "../../navigation";
import { elsewhereNeedingYouOf } from "../../rail";
import {
  CAPS,
  FOCUS,
  FONT,
  ITEM_ICON,
  MENU_TRIGGER,
  TEXT_PRIMARY,
} from "../model";

import { settingsHref } from "./route";
import {
  CreateLabel,
  currentOf,
  labelOf,
  PersonalFirst,
  RowBody,
  TriggerBody,
  type WorkspaceViewProps,
} from "./workspaces";

const SHEET_ROW = cn(
  FOCUS,
  "flex h-11 w-full items-center rounded-lg px-3 text-left text-[length:var(--shell-fs-body)] hover:bg-[oklch(var(--shell-row-hover))] disabled:pointer-events-none disabled:h-auto disabled:min-h-11 disabled:items-start disabled:py-2 disabled:opacity-50",
  TEXT_PRIMARY,
);

const SheetAction = ({
  children,
  onPick,
}: {
  readonly children: ReactNode;
  readonly onPick?: () => void;
}) => (
  <button
    className={SHEET_ROW}
    disabled={onPick === undefined}
    onClick={onPick}
    type="button"
  >
    {children}
  </button>
);

const SHEET_DIVIDER = (
  <div className="my-1 h-px bg-[oklch(var(--shell-divider))]" />
);

/** The sheet's rows: the Workspaces, a divider and the two actions. */
const SheetList = ({
  current,
  onDone,
  switcher,
}: {
  readonly current: Workspace;
  readonly onDone: () => void;
  readonly switcher: WorkspaceViewProps;
}) => {
  const then = (action?: () => void) =>
    action === undefined
      ? undefined
      : () => {
          onDone();
          action();
        };
  return (
    <>
      <PersonalFirst
        divider={SHEET_DIVIDER}
        render={(workspace) => (
          <button
            aria-current={workspace.id === current.id ? "true" : undefined}
            className={SHEET_ROW}
            key={workspace.id}
            onClick={() => {
              onDone();
              switcher.onSelect(workspace.id);
            }}
            type="button"
          >
            <RowBody
              current={workspace.id === current.id}
              user={switcher.user}
              workspace={workspace}
            />
          </button>
        )}
        workspaces={switcher.workspaces}
      />
      {SHEET_DIVIDER}
      <SheetAction onPick={then(switcher.onCreate)}>
        <Plus aria-hidden="true" className={ITEM_ICON} strokeWidth={1.5} />
        <CreateLabel offered={switcher.onCreate !== undefined} />
      </SheetAction>
      <ShellLink
        className={SHEET_ROW}
        href={settingsHref("workspace")}
        onClick={onDone}
      >
        <Settings aria-hidden="true" className={ITEM_ICON} strokeWidth={1.5} />
        Workspace settings
      </ShellLink>
    </>
  );
};

/** Below `md`: the compact name and chevron, and the bottom sheet they open. */
export const WorkspaceSheet = ({
  compact = false,
  ...props
}: WorkspaceViewProps & {
  /**
   * The page beside it shows a title of its own: the trigger shows the
   * Workspace's tile alone, so the phone bar names one thing, and its
   * label still names the Workspace.
   */
  readonly compact?: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const current = currentOf(props);
  if (current === undefined) return null;
  const elsewhere = elsewhereNeedingYouOf(props.workspaces, current.id);
  return (
    <Sheet onOpenChange={setOpen} open={open}>
      <SheetTrigger asChild>
        <button
          aria-label={labelOf(current, elsewhere)}
          className={cn(MENU_TRIGGER, "inline-flex items-center md:hidden")}
          type="button"
        >
          <TriggerBody
            current={current}
            elsewhere={elsewhere}
            named={!compact}
            user={props.user}
          />
        </button>
      </SheetTrigger>
      <SheetContent
        aria-describedby={undefined}
        className={cn(
          FONT,
          "gap-0 rounded-t-xl border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-canvas))] p-2 pb-4",
        )}
        side="bottom"
      >
        <SheetTitle className={cn(CAPS, "px-3 pb-2 pt-3")}>
          Workspaces
        </SheetTitle>
        <SheetList
          current={current}
          onDone={() => {
            setOpen(false);
          }}
          switcher={props}
        />
      </SheetContent>
    </Sheet>
  );
};
