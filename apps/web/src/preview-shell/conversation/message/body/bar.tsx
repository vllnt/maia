"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import {
  Check,
  Copy,
  Ellipsis,
  GitBranch,
  Link2,
  type LucideIcon,
  MessageSquareQuote,
  Pencil,
  RotateCcw,
  SquareCode,
} from "lucide-react";

import { TOUCH_TARGET } from "../../../../rows";
import type { ConversationMessage, ForkPoint } from "../../..";
import {
  type ActionId,
  actionsOf,
  copiedTextOf,
  type MessageAction,
} from "../clipboard";
import { copyPermalink } from "../clipboard";
import { copyText } from "../clipboard";
import { BAR_ATTRIBUTE, moveBetweenBars } from "../clipboard";

import { useCopy } from "./use-copy";

const ICONS: Readonly<Record<ActionId, LucideIcon>> = {
  copy: Copy,
  "copy-code": SquareCode,
  "copy-prompt": MessageSquareQuote,
  edit: Pencil,
  fork: GitBranch,
  permalink: Link2,
  retry: RotateCcw,
};

/** The actions the row shows as icons; the rest live in the "More" menu. */
const IN_ROW: ReadonlySet<ActionId> = new Set([
  "copy",
  "copy-prompt",
  "permalink",
]);

/** 44 px on a phone and wherever a finger presses; 28 px under a mouse from 768 px. */
const BUTTON = `inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[oklch(var(--shell-text-secondary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))] md:h-7 md:w-7 ${TOUCH_TARGET}`;
const ICON = "h-3.5 w-3.5";

export type MessageBarProps = {
  /** The conversation's messages and the place of this one among them. */
  readonly index: number;
  readonly messages: readonly ConversationMessage[];
  /** Opens the person's message for editing at its turn; Edit needs `onFork` too. */
  readonly onEdit?: (point: ForkPoint) => void;
  /** Starts a new Session at a turn: Fork and Retry; absent leaves them and Edit disabled. */
  readonly onFork?: (point: ForkPoint) => void;
  readonly onOpenChange: (open: boolean) => void;
  /** Whether the "More" menu is open: the message opens it on a long press too. */
  readonly open: boolean;
  /** A phone tap has opened this row. */
  readonly revealed: boolean;
  /** Which side the row sits on: the person's own messages sit right. */
  readonly side: "end" | "start";
};

/** The program each copy action runs; the others have none. */
const programOf = (
  action: ActionId,
  messages: readonly ConversationMessage[],
  index: number,
) => {
  if (action === "permalink") {
    const id = messages[index]?.id;
    return id === undefined ? undefined : copyPermalink(id);
  }
  const text = copiedTextOf(action, messages, index);
  return text === undefined ? undefined : copyText(text);
};

const doneLabel = (ok: boolean) => (ok ? "Copied" : "Copy failed");

type ActionsProps = {
  readonly actions: readonly MessageAction[];
  /** What a control says now: its label, or how its copy went. */
  readonly labelOf: (action: MessageAction) => string;
  readonly run: (action: MessageAction) => void;
};

/** The icons of the row: Copy, Copy prompt and the link, with a check once copied. */
const RowButtons = ({
  actions,
  className,
  copied,
  labelOf,
  run,
}: ActionsProps & {
  /** More classes on each icon, such as the phone's shut row. */
  readonly className?: string;
  /** The key of the control whose copy worked. */
  readonly copied?: string;
}) =>
  actions
    .filter((action) => IN_ROW.has(action.id))
    .map((action) => {
      const Icon = copied === action.id ? Check : ICONS[action.id];
      return (
        <button
          aria-label={labelOf(action)}
          className={`${BUTTON} ${className ?? ""}`}
          key={action.id}
          onClick={() => {
            run(action);
          }}
          title={labelOf(action)}
          type="button"
        >
          <Icon aria-hidden="true" className={ICON} strokeWidth={1.5} />
        </button>
      );
    });

/** One entry of the "More" menu; a disabled one stays focusable and says what it needs. */
const MenuEntry = ({
  action,
  labelOf,
  run,
}: Omit<ActionsProps, "actions"> & { readonly action: MessageAction }) => {
  const Icon = ICONS[action.id];
  const off = action.missing !== undefined;
  return (
    <DropdownMenuItem
      aria-disabled={off ? "true" : undefined}
      className={
        off
          ? "items-start text-[oklch(var(--shell-text-muted))]"
          : "items-start"
      }
      onSelect={(event) => {
        if (off) {
          event.preventDefault();
          return;
        }
        run(action);
      }}
      title={action.missing}
    >
      <Icon
        aria-hidden="true"
        className={`${ICON} mt-0.5 shrink-0`}
        strokeWidth={1.5}
      />
      <span className="flex min-w-0 flex-col">
        <span>{labelOf(action)}</span>
        {off ? (
          <span className="text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]">
            {action.missing}
          </span>
        ) : null}
      </span>
    </DropdownMenuItem>
  );
};

/** The "More" menu: every action of the message. */
const MoreMenu = ({
  actions,
  labelOf,
  onOpenChange,
  open,
  run,
  side,
}: ActionsProps & Pick<MessageBarProps, "onOpenChange" | "open" | "side">) => (
  <DropdownMenu onOpenChange={onOpenChange} open={open}>
    <DropdownMenuTrigger asChild>
      <button
        aria-label="More message actions"
        className={BUTTON}
        title="More message actions"
        type="button"
      >
        <Ellipsis aria-hidden="true" className={ICON} strokeWidth={1.5} />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      align={side === "end" ? "end" : "start"}
      className="max-w-[18rem]"
    >
      {actions.map((action) => (
        <MenuEntry
          action={action}
          key={action.id}
          labelOf={labelOf}
          run={run}
        />
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

const ROW =
  "mt-1 flex items-center gap-x-0.5 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/message:opacity-100 [@media(hover:hover)]:group-hover/message:opacity-100";

/**
 * A tap reveals the row independently of focus. Tab to More also shows
 * the row. In a closed row the icons hide and More keeps its Tab stop.
 */
const PHONE_ROW =
  "max-md:sr-only max-md:group-focus-within/message:focus-within:not-sr-only max-md:focus-within:mt-1";
const PHONE_ICON = "max-md:hidden max-md:group-focus-within/bar:inline-flex";

/**
 * The actions of one message: Copy, Copy prompt and the link as icons, and
 * every action in the "More" menu, where a disabled one says what it needs.
 * The row shows on hover or focus where a pointer hovers, and always on
 * touch wider than a phone, where a long press on the message opens the
 * menu too. A phone keeps the row visible for its menu and copy feedback.
 */
export const MessageBar = ({
  index,
  messages,
  onEdit,
  onFork,
  onOpenChange,
  open,
  revealed,
  side,
}: MessageBarProps) => {
  const actions = actionsOf(messages, index, { fork: onFork !== undefined });
  const { copy, state } = useCopy();
  const run = (action: MessageAction) => {
    if (action.missing !== undefined) return;
    if (action.point !== undefined) {
      if (action.id === "edit") onEdit?.(action.point);
      else onFork?.(action.point);
      return;
    }
    const program = programOf(action.id, messages, index);
    if (program !== undefined) copy(action.id, program);
  };
  const labelOf = (action: MessageAction) =>
    state?.key === action.id ? doneLabel(state.ok) : action.label;
  if (actions.length === 0) return null;
  const shown = revealed || open || state !== undefined;
  const shared = { actions, labelOf, run };
  return (
    <div
      className={`group/bar ${ROW} ${shown ? "[@media(hover:hover)]:opacity-100" : PHONE_ROW} ${side === "end" ? "justify-end" : ""}`}
      {...{ [BAR_ATTRIBUTE]: "" }}
      aria-label="Message actions"
      onKeyDownCapture={moveBetweenBars}
      role="toolbar"
    >
      <RowButtons
        {...shared}
        className={shown ? undefined : PHONE_ICON}
        {...(state?.ok === true ? { copied: state.key } : {})}
      />
      <MoreMenu
        {...shared}
        onOpenChange={onOpenChange}
        open={open}
        side={side}
      />
    </div>
  );
};
