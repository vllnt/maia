"use client";

import { type RefObject, useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  cn,
  TooltipProvider,
} from "@vllnt/ui";
import { PanelLeft } from "lucide-react";

import { inboxPath } from "../inbox";

import { NotificationsBell } from "./bell";
import { MenuStrip } from "./menubar";
import { type CommandId, menusFor, type PanesShown } from "./menus";
import { type AboutLine, CHANNEL_LABEL, type TopBarData } from "./model";
import type { Screen } from "./route";
import { NodeStatusDot, UsageRing } from "./status";
import { FONT, ICON, ICON_BUTTON } from "./styles";
import { UserMenu } from "./user-menu";
import {
  splitWorkspaces,
  WorkspaceSheet,
  type WorkspaceSwitcherProps,
} from "./workspaces";

export type TopBarProps = {
  /** Where the bar sits in the frame; the bar sets no width or position of its own. */
  readonly className?: string;
  readonly data: TopBarData;
  /** True on macOS and iOS: shortcuts print with `⌘`, otherwise with `Ctrl`. */
  readonly isMac: boolean;
  /**
   * A person picked a command. The frame answers every `CommandId` except
   * `about` and `sign-out`, which the bar answers with its own dialog; link
   * items navigate themselves and never come here.
   */
  readonly onCommand: (id: CommandId) => void;
  /** A person confirmed Sign out. */
  readonly onSignOut: () => void;
  /** `screenOf(pathname)`: which context menus the bar shows. */
  readonly screen: Screen;
  /** Which panes show now, so the View menu says Hide or Show. */
  readonly shown: PanesShown;
  /** The short title below `md`, where the context menus fold away. */
  readonly title: string;
  /** The Workspace switcher: the list, the current one and what each choice does. */
  readonly workspace: WorkspaceSwitcherProps;
};

/** The two commands the bar answers with a dialog of its own. */
type BarDialogId = "about" | "sign-out";

const COPY: Readonly<
  Record<
    BarDialogId,
    {
      /** The confirming button; a dialog without one informs and has Close. */
      readonly action?: string;
      readonly description: string;
      readonly title: string;
    }
  >
> = {
  about: {
    description:
      "Maia runs your work on a Node you own. Sessions, Agents and Routines live in Projects, and every action leaves a trace you can read.",
    title: "About Maia",
  },
  "sign-out": {
    action: "Sign out",
    description:
      "You will need to sign in again to use this Node from this browser. Sessions keep running on the Node.",
    title: "Sign out of Maia?",
  },
};

/**
 * The bar's dialog: About Maia, or the question before Sign out. The bar keeps
 * `id` while the dialog fades out, so the text stays until the dialog closes, and
 * `returnFocus` sends focus back to the menu that opened it.
 */
const BarDialog = ({
  about = [],
  channel,
  id,
  onClose,
  onConfirm,
  open,
  returnFocus,
}: {
  /** What About lists of the running build. */
  readonly about?: readonly AboutLine[];
  /** The badge of a channel other than Stable, which About names. */
  readonly channel?: string;
  readonly id: BarDialogId;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
  readonly open: boolean;
  readonly returnFocus: () => void;
}) => {
  const copy = COPY[id];
  const { action, description } = copy;
  const title =
    id === "about" && channel !== undefined
      ? `About Maia ${channel}`
      : copy.title;
  return (
    <AlertDialog
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      <AlertDialogContent
        className={FONT}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {id === "about" && about.length > 0 ? (
          <BuildList lines={about} />
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel>
            {action === undefined ? "Close" : "Cancel"}
          </AlertDialogCancel>
          {action === undefined ? null : (
            <AlertDialogAction onClick={onConfirm}>{action}</AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** About's rows of the running build, label beside value. */
const BuildList = ({ lines }: { readonly lines: readonly AboutLine[] }) => (
  <dl
    className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm"
    data-testid="about-build"
  >
    {lines.map(({ label, value }) => (
      <div className="contents" key={label}>
        <dt className="text-[oklch(var(--shell-text-secondary))]">{label}</dt>
        <dd className="m-0 break-words font-mono text-xs leading-5">{value}</dd>
      </div>
    ))}
  </dl>
);

const workspaceNameOf = ({ currentId, workspaces }: WorkspaceSwitcherProps) =>
  (workspaces.find(({ id }) => id === currentId) ?? workspaces[0])?.name ?? "";

/**
 * Opens the bar's own dialogs and remembers which menu trigger was open, so
 * focus returns there when the dialog closes.
 */
const useBarDialog = (header: RefObject<HTMLElement | null>) => {
  const opener = useRef<HTMLElement | null>(null);
  const [dialog, setDialog] = useState<BarDialogId>("about");
  const [open, setOpen] = useState(false);
  return {
    dialog,
    handleClose: () => {
      setOpen(false);
    },
    open,
    returnFocus: () => {
      opener.current?.focus();
    },
    show: (id: BarDialogId) => {
      // The menu that holds the item stays open until now, so its trigger is findable.
      opener.current =
        header.current?.querySelector<HTMLElement>(
          '[aria-haspopup="menu"][data-state="open"]',
        ) ?? null;
      setDialog(id);
      setOpen(true);
    },
  };
};

/** Below `md` the sidebar is a drawer: this opens it, as View › Show sidebar and `[` do. */
const SidebarButton = ({ onOpen }: { readonly onOpen: () => void }) => (
  <button
    aria-label="Show the sidebar"
    className={cn(ICON_BUTTON, "md:hidden")}
    onClick={onOpen}
    title="Sidebar ["
    type="button"
  >
    <PanelLeft aria-hidden="true" className={ICON} strokeWidth={1.5} />
  </button>
);

/** What "Revocation unconfirmed" means, on hover and focus. */
const UNCONFIRMED_DETAIL =
  "This browser is signed out, but the Node did not confirm it ended the session. The Node ends it when it expires.";

/** This tab signed out, but the Node did not confirm it ended the session. */
const RevocationUnconfirmed = () => (
  <span
    className="shrink-0 truncate rounded-sm border border-[oklch(var(--status-needs-you)/0.5)] px-1 text-[length:var(--shell-fs-meta)] text-[oklch(var(--status-needs-you))]"
    role="status"
    title={UNCONFIRMED_DETAIL}
  >
    Revocation unconfirmed
  </span>
);

/**
 * The right end of the bar: a revocation notice after an unconfirmed
 * sign-out, the Inbox bell, the usage ring, the Node dot and the avatar menu.
 */
const BarEnd = ({
  data,
  inbox,
  isMac,
  run,
  workspaceName,
}: {
  readonly data: TopBarData;
  readonly inbox: string;
  readonly isMac: boolean;
  readonly run: (id: CommandId) => void;
  readonly workspaceName: string;
}) => (
  <>
    {data.revocation === "unconfirmed" ? <RevocationUnconfirmed /> : null}
    <NotificationsBell
      inboxHref={inbox}
      key={inbox}
      notifications={data.notifications}
    />
    <span className="contents max-md:hidden">
      <UsageRing meters={data.usage} />
      <NodeStatusDot connection={data.node} />
    </span>
    <UserMenu
      isMac={isMac}
      node={data.node}
      run={run}
      user={data.user}
      workspaceName={workspaceName}
    />
  </>
);

/** The page's title in the bar on a phone, whole in its title when cut off. */
const PhoneTitle = ({ title }: { readonly title: string }) => (
  <span
    className="min-w-0 flex-1 truncate text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] md:hidden"
    title={title}
  >
    {title}
  </span>
);

/**
 * What a picked command does: About and Sign out open the bar's dialog,
 * Personal selects the Personal Workspace, and the frame answers the rest.
 */
const barCommandsOf = (
  show: (id: BarDialogId) => void,
  workspace: WorkspaceSwitcherProps,
  onCommand: (id: CommandId) => void,
) => {
  const personalId = splitWorkspaces(workspace.workspaces).personal?.id;
  const run = (id: CommandId) => {
    if (id === "about" || id === "sign-out") show(id);
    else if (id === "go-personal" && personalId !== undefined)
      workspace.onSelect(personalId);
    else onCommand(id);
  };
  return { personalId, run };
};

/**
 * The menu bar across the top of the app, as in an OS: the Maia menu, the
 * Workspace switcher and the context menus of the screen at the left; the
 * Inbox bell, the usage ring, the Node dot and the avatar menu at the right.
 * The sidebar holds the one search field, which opens the launcher. Below `md`
 * the left holds the Maia mark and a short title, and the Maia menu folds in the rest.
 * About and Sign out open a dialog here, Personal selects the Personal
 * Workspace, and every other command goes to `onCommand`.
 */
export const TopBar = ({
  className,
  data,
  isMac,
  onCommand,
  onSignOut,
  screen,
  shown,
  title,
  workspace,
}: TopBarProps) => {
  const header = useRef<HTMLElement>(null);
  const bar = useBarDialog(header);
  const switcher = { ...workspace, user: data.user };
  const badge = CHANNEL_LABEL[data.channel ?? "stable"];
  const { personalId, run } = barCommandsOf(bar.show, workspace, onCommand);
  const menus = menusFor(screen, {
    hasPersonal: personalId !== undefined,
    recentSessions: data.recentSessions,
    shown,
    workspaceId: workspace.currentId,
  });
  return (
    <TooltipProvider delayDuration={300}>
      <header
        className={cn(
          FONT,
          "flex h-8 shrink-0 items-center gap-1 border-b border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-canvas))] px-2 text-[oklch(var(--shell-text-primary))] md:px-3",
          className,
        )}
        ref={header}
      >
        {shown.rail ? null : (
          <SidebarButton
            onOpen={() => {
              run("toggle-rail");
            }}
          />
        )}
        <MenuStrip
          {...(badge === undefined ? {} : { badge })}
          {...(data.checkout === undefined ? {} : { checkout: data.checkout })}
          isMac={isMac}
          menus={menus}
          run={run}
          workspace={switcher}
        />
        <WorkspaceSheet {...switcher} compact={title !== ""} />
        <PhoneTitle title={title} />
        <span className="max-md:hidden md:flex-1" />
        <BarEnd
          data={data}
          inbox={inboxPath(workspace.currentId)}
          isMac={isMac}
          run={run}
          workspaceName={workspaceNameOf(workspace)}
        />
      </header>
      <BarDialog
        {...(data.about === undefined ? {} : { about: data.about })}
        {...(badge === undefined ? {} : { channel: badge })}
        id={bar.dialog}
        onClose={bar.handleClose}
        onConfirm={onSignOut}
        open={bar.open}
        returnFocus={bar.returnFocus}
      />
    </TooltipProvider>
  );
};
