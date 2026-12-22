"use client";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import {
  Check,
  Keyboard,
  LogOut,
  Monitor,
  Moon,
  Settings,
  Sun,
  UserRound,
} from "lucide-react";
import { useTheme } from "next-themes";
import type { ComponentType, ReactNode } from "react";

import { TOUCH_TARGET } from "../../../rows";
import { ShellLink as Link } from "../../navigation";
import { initialsOf } from "../../rail";
import type { NodeConnection, TopBarUser } from "../model";
import { type CommandId, commandOf, formatShortcut } from "../model";
import {
  CAPS,
  CHECK_ROW,
  FOCUS,
  FONT,
  ITEM_ICON,
  SEPARATOR,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from "../model";

import { settingsHref } from "./route";
import { nodeDescriptionOf } from "./status";

type IconType = ComponentType<{ className?: string }>;

export const THEMES: readonly {
  readonly Icon: IconType;
  readonly label: string;
  readonly value: string;
}[] = [
  { Icon: Moon, label: "Dark", value: "dark" },
  { Icon: Sun, label: "Light", value: "light" },
  { Icon: Monitor, label: "System", value: "system" },
];

/** The person's picture, or their initials on the shell's bubble surface. */
export const UserAvatar = ({
  className,
  user,
}: {
  readonly className: string;
  readonly user: TopBarUser;
}) => (
  <Avatar className={className}>
    {user.imageUrl === undefined ? null : (
      <AvatarImage alt="" src={user.imageUrl} />
    )}
    <AvatarFallback
      className={cn(
        "bg-[oklch(var(--shell-bubble-bg))] text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-semibold)]",
        TEXT_PRIMARY,
      )}
    >
      {initialsOf(user.name)}
    </AvatarFallback>
  </Avatar>
);

/** The name and handle at the top of the menu. */
const Identity = ({ user }: { readonly user: TopBarUser }) => (
  <DropdownMenuLabel className="flex items-center gap-2.5 py-2 font-normal">
    <UserAvatar className="size-8" user={user} />
    <span className="min-w-0">
      <span
        className={cn(
          "block truncate text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-row)]",
          TEXT_PRIMARY,
        )}
      >
        {user.name}
      </span>
      <span
        className={cn(
          "block truncate text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]",
          TEXT_SECONDARY,
        )}
      >
        @{user.handle}
      </span>
    </span>
  </DropdownMenuLabel>
);

/** The current Workspace; below `md` the bar has no Node dot, so a second line names the Node's state. */
const WorkspaceRows = ({
  node,
  workspaceName,
}: {
  readonly node: NodeConnection;
  readonly workspaceName: string;
}) => (
  <>
    <DropdownMenuLabel className="flex items-baseline justify-between gap-3 py-1 font-normal">
      <span className={CAPS}>Workspace</span>
      <span
        className={cn(
          "min-w-0 truncate text-[length:var(--shell-fs-row)]",
          TEXT_PRIMARY,
        )}
      >
        {workspaceName}
      </span>
    </DropdownMenuLabel>
    <DropdownMenuLabel
      className={cn(
        "py-1 text-[length:var(--shell-fs-meta)] font-normal md:hidden",
        TEXT_SECONDARY,
      )}
    >
      {nodeDescriptionOf(node)}
    </DropdownMenuLabel>
  </>
);

const LinkItem = ({
  children,
  href,
  Icon,
}: {
  readonly children: ReactNode;
  readonly href: string;
  readonly Icon: IconType;
}) => (
  <DropdownMenuItem asChild>
    <Link href={href}>
      <Icon aria-hidden="true" className={ITEM_ICON} />
      {children}
    </Link>
  </DropdownMenuItem>
);

/** Dark, light or system, kept by the theme provider. */
const ThemeGroup = () => {
  const { setTheme, theme } = useTheme();
  return (
    <>
      <DropdownMenuLabel
        className={cn(CAPS, "py-1 font-[var(--shell-fw-semibold)]")}
      >
        Theme
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup onValueChange={setTheme} value={theme ?? "dark"}>
        {THEMES.map(({ Icon, label, value }) => (
          <DropdownMenuRadioItem
            className={CHECK_ROW}
            key={value}
            value={value}
          >
            <Icon aria-hidden="true" className={ITEM_ICON} />
            {label}
            <Check
              aria-hidden="true"
              className="ml-auto h-4 w-4 opacity-0 group-data-[state=checked]:opacity-100"
            />
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
};

/**
 * The avatar at the top right and its menu: the person's name and handle, the
 * current Workspace, Account, Settings, Keyboard shortcuts, the theme and
 * Sign out. The commands go to the bar, which asks before it signs out.
 */
export const UserMenu = ({
  isMac,
  node,
  run,
  user,
  workspaceName,
}: {
  readonly isMac: boolean;
  readonly node: NodeConnection;
  readonly run: (id: CommandId) => void;
  readonly user: TopBarUser;
  readonly workspaceName: string;
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button
        aria-label={`Account menu, ${user.name}`}
        className={cn(
          FOCUS,
          TOUCH_TARGET,
          "flex h-6 w-6 shrink-0 items-center justify-center rounded-full hover:ring-2 hover:ring-[oklch(var(--shell-composer-border))] data-[state=open]:ring-2 data-[state=open]:ring-[oklch(var(--shell-composer-border))]",
        )}
        type="button"
      >
        <UserAvatar className="size-5 [&>span]:text-[9px]" user={user} />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      align="end"
      className={cn(FONT, "w-64")}
      collisionPadding={8}
      sideOffset={6}
    >
      <Identity user={user} />
      <DropdownMenuSeparator className={SEPARATOR} />
      <WorkspaceRows node={node} workspaceName={workspaceName} />
      <DropdownMenuSeparator className={SEPARATOR} />
      <LinkItem href={settingsHref("account")} Icon={UserRound}>
        Account
      </LinkItem>
      <LinkItem href={settingsHref()} Icon={Settings}>
        Settings
      </LinkItem>
      <DropdownMenuItem
        onSelect={() => {
          run("shortcuts");
        }}
      >
        <Keyboard aria-hidden="true" className={ITEM_ICON} />
        {commandOf("shortcuts").label}
        <DropdownMenuShortcut>
          {formatShortcut(commandOf("shortcuts").keys, isMac)}
        </DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuSeparator className={SEPARATOR} />
      <ThemeGroup />
      <DropdownMenuSeparator className={SEPARATOR} />
      <DropdownMenuItem
        onSelect={() => {
          run("sign-out");
        }}
      >
        <LogOut aria-hidden="true" className={ITEM_ICON} />
        {commandOf("sign-out").label}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
);
