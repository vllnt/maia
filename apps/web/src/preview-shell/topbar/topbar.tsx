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
  Menubar,
  TooltipProvider,
} from "@vllnt/ui";
import { PanelLeft } from "lucide-react";

import type { BuildFacts, ReleaseChannel } from "../frame";
import { inboxPath } from "../inbox";

import { NotificationsBell } from "./bell";
import { Brand } from "./brand";
import type { CommandId, PanesShown } from "./menus";
import {
  type AboutLine,
  aboutLines,
  CHANNEL_LABEL,
  type TopBarData,
} from "./model";
import { NodeStatusDot, UsageRing } from "./status";
import { FONT, ICON, ICON_BUTTON } from "./styles";
import { UserMenu } from "./user-menu";
import {
  WorkspaceMenu,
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
   * A person picked a command in the bar. The frame answers every
   * `CommandId` except `sign-out`, which the bar confirms in its own
   * dialog; link items navigate themselves and never come here.
   */
  readonly onCommand: (id: CommandId) => void;
  /** A person confirmed Sign out. */
  readonly onSignOut: () => void;
  /** Which panes show now: the bar offers the sidebar button while the sidebar stays shut. */
  readonly shown: PanesShown;
  /** The short title below `md`, beside the Workspace switcher. */
  readonly title: string;
  /** The Workspace switcher: the list, the current one and what each choice does. */
  readonly workspace: WorkspaceSwitcherProps;
};

/** The dialogs of the bar's commands: About, which the frame opens, and Sign out, which the bar confirms. */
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
 * A command's dialog: About Maia, or the question before Sign out.
 * `returnFocus`, when given, sends focus back to the menu that opened it;
 * without it, the dialog's library places focus when it closes.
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
  readonly returnFocus?: () => void;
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
          if (returnFocus === undefined) return;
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
 * About Maia, as the frame opens it from the launcher: what Maia is, a
 * channel other than Stable in its title, and the running build
 * (`aboutLines`).
 */
export const AboutDialog = ({
  build,
  channel,
  onClose,
  open,
}: {
  /** What the shell and the Node reported of their builds. */
  readonly build: BuildFacts;
  /** The running app's release channel. */
  readonly channel: ReleaseChannel;
  readonly onClose: () => void;
  readonly open: boolean;
}) => {
  const badge = CHANNEL_LABEL[channel];
  return (
    <BarDialog
      about={aboutLines(channel, build)}
      {...(badge === undefined ? {} : { channel: badge })}
      id="about"
      onClose={onClose}
      onConfirm={onClose}
      open={open}
    />
  );
};

/**
 * Opens the Sign out question and remembers which menu trigger was open, so
 * focus returns there when the dialog closes.
 */
const useSignOutDialog = (header: RefObject<HTMLElement | null>) => {
  const opener = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  return {
    handleClose: () => {
      setOpen(false);
    },
    open,
    returnFocus: () => {
      opener.current?.focus();
    },
    show: () => {
      opener.current =
        header.current?.querySelector<HTMLElement>(
          '[aria-haspopup="menu"][data-state="open"]',
        ) ?? null;
      setOpen(true);
    },
  };
};

/** While the sidebar stays shut (below `md` a drawer), this opens it, as `[` does. */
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
 * The bar across the top of the app: the Maia mark and the Workspace
 * switcher at the left; the Inbox bell, the usage ring, the Node dot and the
 * avatar menu at the right. It draws no menu bar: the launcher (Mod+K) runs
 * every command, and a shell lists them in its own native menus. The
 * sidebar holds the one search field, which opens the launcher. Below `md`
 * the switcher is a compact sheet beside a short title. Sign out asks here
 * first; every other command goes to `onCommand`.
 */
export const TopBar = ({
  className,
  data,
  isMac,
  onCommand,
  onSignOut,
  shown,
  title,
  workspace,
}: TopBarProps) => {
  const header = useRef<HTMLElement>(null);
  const signOut = useSignOutDialog(header);
  const switcher = { ...workspace, user: data.user };
  const badge = CHANNEL_LABEL[data.channel ?? "stable"];
  const run = (id: CommandId) => {
    if (id === "sign-out") signOut.show();
    else onCommand(id);
  };
  return (
    <TooltipProvider delayDuration={300}>
      <header
        className={cn(
          FONT,
          "flex min-h-8 shrink-0 items-center [@media(pointer:coarse)]:min-h-11 gap-1 border-b border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-canvas))] px-2 text-[oklch(var(--shell-text-primary))] md:px-3",
          className,
        )}
        id="preview-topbar"
        ref={header}
        tabIndex={-1}
      >
        {shown.rail ? null : (
          <SidebarButton
            onOpen={() => {
              run("toggle-rail");
            }}
          />
        )}
        <Brand
          {...(badge === undefined ? {} : { badge })}
          {...(data.checkout === undefined ? {} : { checkout: data.checkout })}
        />
        <Menubar className="h-6 gap-0.5 space-x-0 rounded-none border-0 bg-transparent p-0 max-md:hidden">
          <WorkspaceMenu {...switcher} />
        </Menubar>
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
        id="sign-out"
        onClose={signOut.handleClose}
        onConfirm={onSignOut}
        open={signOut.open}
        returnFocus={signOut.returnFocus}
      />
    </TooltipProvider>
  );
};
