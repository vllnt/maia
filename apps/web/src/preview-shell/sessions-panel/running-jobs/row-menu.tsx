"use client";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import {
  AlarmClock,
  AlarmClockOff,
  Archive,
  ArchiveRestore,
  Check,
  Ellipsis,
  ExternalLink,
  PanelTop,
  Pencil,
  Pin,
  PinOff,
} from "lucide-react";

import { TOUCH_TARGET } from "../../../rows";
import { type Point, usePointAnchor } from "../../session-card";

import type { RowActionId } from "./session-row";

/** One thing a person does to a Session row: its words, its key and the call. */
export type RowAction = {
  /** The menu offers these in a submenu (Snooze: 1 hour, Tonight…); the key runs `run`. */
  readonly choices?: readonly {
    readonly label: string;
    readonly run: () => void;
  }[];
  readonly id: RowActionId;
  /** The key on a focused row: `R`, `P`, `E`, `D`, `H`, `U`. */
  readonly key: string;
  /** The words of its menu item and tooltip: "Rename", "Unpin". */
  readonly label: string;
  /** The action undoes a state the row holds now (Unpin, Unsnooze). */
  readonly on?: true;
  readonly run: () => void;
};

export type RowMenuProps = {
  /** What the row offers, in menu order; empty leaves Open alone. */
  readonly actions: readonly RowAction[];
  /** The row's link; absent turns "Open in new tab" off. */
  readonly href?: string;
  readonly onOpen: () => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
  /** Where a right-click opened the menu; absent, it opens under the "…" button. */
  readonly point?: Point;
  /** The Session's title, for the buttons' names. */
  readonly title: string;
};

const ITEM = "gap-x-2 text-[length:var(--shell-fs-row)]";
const ICON = "h-3.5 w-3.5";
const BUTTON = cn(
  TOUCH_TARGET,
  "h-6 w-6 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-composer-border)/0.5)] hover:text-[oklch(var(--shell-text-primary))] data-[state=open]:text-[oklch(var(--shell-text-primary))]",
);

/** An action's icon: Unpin shows the pin crossed out. */
const ActionIcon = ({ action }: { readonly action: RowAction }) => {
  switch (action.id) {
    case "archive":
      return <Archive aria-hidden="true" className={ICON} />;
    case "done":
      return <Check aria-hidden="true" className={ICON} />;
    case "pin":
      return action.on === true ? (
        <PinOff aria-hidden="true" className={ICON} />
      ) : (
        <Pin aria-hidden="true" className={ICON} />
      );
    case "rename":
      return <Pencil aria-hidden="true" className={ICON} />;
    case "restore":
      return <ArchiveRestore aria-hidden="true" className={ICON} />;
    case "snooze":
      return action.on === true ? (
        <AlarmClockOff aria-hidden="true" className={ICON} />
      ) : (
        <AlarmClock aria-hidden="true" className={ICON} />
      );
  }
};

/**
 * The actions a row shows as buttons, left to right, and the narrowest row
 * each fits in; a row too narrow keeps it in the "…" menu. A touch screen
 * has no hover, so it keeps every action in the menu.
 */
const INLINE: readonly {
  readonly fits: string;
  readonly id: RowActionId;
}[] = [
  { fits: "hidden [@container(min-width:22rem)]:inline-flex", id: "rename" },
  { fits: "hidden [@container(min-width:18rem)]:inline-flex", id: "pin" },
  { fits: "inline-flex", id: "done" },
  { fits: "inline-flex", id: "archive" },
  { fits: "inline-flex", id: "restore" },
];

/** One action as an icon button with its name, key and tooltip. */
const ActionButton = ({
  action,
  fits,
  title,
}: {
  readonly action: RowAction;
  readonly fits: string;
  readonly title: string;
}) => {
  const handleClick = action.run;
  return (
    <Button
      aria-keyshortcuts={action.key}
      aria-label={`${action.label} ${title}`}
      className={cn(BUTTON, fits, "[@media(hover:none)]:hidden")}
      onClick={handleClick}
      size="icon"
      // The list stays one Tab stop: the row's own keys reach every action.
      tabIndex={-1}
      title={`${action.label} (${action.key})`}
      type="button"
      variant="ghost"
    >
      <ActionIcon action={action} />
    </Button>
  );
};

/** An action with choices as a submenu: its words open them, and the key still runs it. */
const ActionSub = ({
  action,
  choices,
}: {
  readonly action: RowAction;
  readonly choices: NonNullable<RowAction["choices"]>;
}) => (
  <DropdownMenuSub>
    <DropdownMenuSubTrigger className={ITEM}>
      <ActionIcon action={action} />
      {action.label}
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="min-w-40 font-[family-name:var(--shell-font-sans)]">
      {choices.map(({ label, run }) => (
        <DropdownMenuItem className={ITEM} key={label} onSelect={run}>
          {label}
        </DropdownMenuItem>
      ))}
    </DropdownMenuSubContent>
  </DropdownMenuSub>
);

/** One action in the "…" menu, with its key. */
const ActionItem = ({ action }: { readonly action: RowAction }) => {
  const handleSelect = action.run;
  if (action.choices !== undefined)
    return <ActionSub action={action} choices={action.choices} />;
  return (
    <DropdownMenuItem className={ITEM} onSelect={handleSelect}>
      <ActionIcon action={action} />
      {action.label}
      <DropdownMenuShortcut className="[@media(pointer:coarse)]:hidden">
        {action.key}
      </DropdownMenuShortcut>
    </DropdownMenuItem>
  );
};

/** Open and Open in new tab: every row has them. */
const OpenItems = ({ href, onOpen }: Pick<RowMenuProps, "href" | "onOpen">) => (
  <>
    <DropdownMenuItem className={ITEM} onSelect={onOpen}>
      <PanelTop aria-hidden="true" className={ICON} strokeWidth={1.5} />
      Open
    </DropdownMenuItem>
    {href === undefined ? (
      <DropdownMenuItem className={ITEM} disabled>
        <ExternalLink aria-hidden="true" className={ICON} strokeWidth={1.5} />
        Open in new tab
      </DropdownMenuItem>
    ) : (
      <DropdownMenuItem asChild className={ITEM}>
        <a href={href} rel="noopener noreferrer" target="_blank">
          <ExternalLink aria-hidden="true" className={ICON} strokeWidth={1.5} />
          Open in new tab
        </a>
      </DropdownMenuItem>
    )}
  </>
);

/**
 * The row's actions: the ones that fit the row's width as buttons, then the
 * "…" button and its menu with Open, Open in new tab and every action with
 * its key. The row opens the same menu on right-click, at the pointer, and
 * on the menu key or Shift+F10, under the "…" button, so the row holds the
 * menu's open state and where it opened.
 */
export const RowMenu = ({
  actions,
  href,
  onOpen,
  onOpenChange,
  open,
  point,
  title,
}: RowMenuProps) => {
  const at = usePointAnchor(point);
  return (
    <span className="flex items-center gap-x-0.5">
      {INLINE.flatMap(({ fits, id }) => {
        const action = actions.find((each) => each.id === id);
        return action === undefined
          ? []
          : [
              <ActionButton
                action={action}
                fits={fits}
                key={id}
                title={title}
              />,
            ];
      })}
      <DropdownMenu onOpenChange={onOpenChange} open={open}>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={`More for ${title}`}
            className={BUTTON}
            size="icon"
            // The list stays one Tab stop: the keyboard opens this menu with the menu key or Shift+F10 on the row.
            tabIndex={-1}
            type="button"
            variant="ghost"
          >
            <Ellipsis
              aria-hidden="true"
              className="h-4 w-4"
              strokeWidth={1.5}
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="min-w-52 font-[family-name:var(--shell-font-sans)]"
          // At the pointer the menu opens below and right of it; the placement flips it near an edge.
          {...(at.anchor === undefined
            ? { align: "end" as const }
            : { align: "start" as const, anchor: at.anchor, sideOffset: 2 })}
        >
          <OpenItems href={href} onOpen={onOpen} />
          {actions.length === 0 ? null : <DropdownMenuSeparator />}
          {actions.map((action) => (
            <ActionItem action={action} key={action.id} />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {at.mark}
    </span>
  );
};
