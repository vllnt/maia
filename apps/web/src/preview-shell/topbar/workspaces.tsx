"use client";

import { type ReactNode, useState } from "react";

import {
  cn,
  MenubarContent,
  MenubarItem,
  MenubarLabel,
  MenubarMenu,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarSeparator,
  MenubarTrigger,
  Sheet,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@vllnt/ui";
import { Check, ChevronsUpDown, Plus, Settings } from "lucide-react";

import { ShellLink } from "../navigation";
import {
  elsewhereNeedingYouOf,
  initialsOf,
  ProjectMarkView,
  WorkspaceTile,
} from "../rail";

import type { TopBarUser } from "./model";
import { settingsHref } from "./route";
import {
  CAPS,
  CHECK_ROW,
  FOCUS,
  FONT,
  ITEM_ICON,
  MENU_TRIGGER,
  REASON,
  SEPARATOR,
  TEXT_PRIMARY,
} from "./styles";
import { UserAvatar } from "./user-menu";

import type { Workspace } from "..";

/*
 * The Workspace switcher, in the bar after the Maia menu. Above `md` the
 * switcher is a menu in the strip, so the arrow keys and hover reach it like
 * the others; below `md` a compact name opens a bottom sheet. Both list the
 * same rows: the person's Personal Workspace first with their picture, a
 * divider, then the team Workspaces with a tile; each row shows what waits on
 * the person there and a check on the current Workspace; then "Create
 * Workspace…" and "Workspace settings".
 */

export type WorkspaceSwitcherProps = {
  readonly currentId: string;
  /** "Create Workspace…"; absent shows the row off, with the CLI line that creates one. */
  readonly onCreate?: () => void;
  readonly onSelect: (workspaceId: string) => void;
  readonly workspaces: readonly Workspace[];
};

/** The switcher's props, with the person whose picture marks Personal. */
export type WorkspaceViewProps = WorkspaceSwitcherProps & {
  readonly user: TopBarUser;
};

/** Personal apart from the team Workspaces, which keep their order. */
export const splitWorkspaces = (workspaces: readonly Workspace[]) => ({
  personal: workspaces.find(({ kind }) => kind === "personal"),
  teams: workspaces.filter(({ kind }) => kind !== "personal"),
});

const currentOf = ({ currentId, workspaces }: WorkspaceSwitcherProps) =>
  workspaces.find(({ id }) => id === currentId) ?? workspaces[0];

const labelOf = (current: Workspace, elsewhere: number) => {
  const here = current.needsYou ?? 0;
  return `Workspace: ${current.name}.${here > 0 ? ` ${here} need you here.` : ""}${elsewhere > 0 ? ` ${elsewhere} waiting in other Workspaces.` : ""} Switch Workspace`;
};

/** A Workspace's tile: the person's picture for Personal, the initials for a team. */
const Tile = ({
  user,
  workspace,
}: {
  readonly user: TopBarUser;
  readonly workspace: Workspace;
}) =>
  workspace.kind === "personal" ? (
    <UserAvatar className="size-5 [&>span]:text-[9px]" user={user} />
  ) : (
    <WorkspaceTile initials={initialsOf(workspace.name)} size="menu" />
  );

/**
 * The trigger's content: the current tile and name, what waits on the person
 * in this Workspace (the number its rail, Inbox and bell show), a chevron,
 * and a dot after the chevron while something waits in another Workspace.
 * The menu rows carry those other counts; a number beside the name always
 * belongs to the Workspace it names.
 */
const TriggerBody = ({
  current,
  elsewhere,
  named = true,
  user,
}: {
  readonly current: Workspace;
  readonly elsewhere: number;
  /** False leaves the name to the trigger's label: the tile alone shows. */
  readonly named?: boolean;
  readonly user: TopBarUser;
}) => (
  <>
    <Tile user={user} workspace={current} />
    {named ? (
      <span
        className={cn(
          "ml-1.5 max-w-[9rem] truncate max-md:max-w-[7rem]",
          TEXT_PRIMARY,
        )}
      >
        {current.name}
      </span>
    ) : null}
    {(current.needsYou ?? 0) > 0 ? (
      <span className="ml-1.5">
        <ProjectMarkView
          mark={{ count: current.needsYou ?? 0, kind: "badge" }}
        />
      </span>
    ) : null}
    <ChevronsUpDown
      aria-hidden="true"
      className="ml-1 h-3 w-3 shrink-0 text-[oklch(var(--shell-text-muted))]"
      strokeWidth={1.5}
    />
    {elsewhere > 0 ? (
      <span
        aria-hidden="true"
        className="ml-0.5 h-[var(--shell-rail-mark-dot)] w-[var(--shell-rail-mark-dot)] shrink-0 rounded-full bg-[oklch(var(--status-needs-you))]"
        data-elsewhere=""
      />
    ) : null}
  </>
);

/** One Workspace row: tile, name, what waits on the person there unless the row is the current Workspace, and the check. */
const RowBody = ({
  current,
  user,
  workspace,
}: {
  readonly current: boolean;
  readonly user: TopBarUser;
  readonly workspace: Workspace;
}) => {
  const waiting = current ? 0 : (workspace.needsYou ?? 0);
  return (
    <>
      <Tile user={user} workspace={workspace} />
      <span className="ml-2 min-w-0 flex-1 truncate">{workspace.name}</span>
      {waiting > 0 ? (
        <ProjectMarkView mark={{ count: waiting, kind: "badge" }} />
      ) : null}
      <Check
        aria-hidden="true"
        className={cn("ml-2 h-4 w-4 shrink-0", current ? "" : "opacity-0")}
      />
    </>
  );
};

const ACTION_ROW = "h-9 gap-0 text-[length:var(--shell-fs-row)]";

/** Why "Create Workspace…" is off: the page cannot create one yet, and the CLI can. */
export const CREATE_WORKSPACE_REASON =
  "Not offered here yet. Use the CLI: maia container create --input-stdin --dry-run";

/** "Create Workspace…", with the reason under it while the page cannot create one. */
const CreateLabel = ({ offered }: { readonly offered: boolean }) => (
  <span className="min-w-0">
    Create Workspace…
    {offered ? null : <span className={REASON}>{CREATE_WORKSPACE_REASON}</span>}
  </span>
);

/** Personal first, the divider when teams follow it, then the teams. */
const PersonalFirst = ({
  divider,
  render,
  workspaces,
}: {
  readonly divider: ReactNode;
  readonly render: (workspace: Workspace) => ReactNode;
  readonly workspaces: readonly Workspace[];
}) => {
  const { personal, teams } = splitWorkspaces(workspaces);
  return (
    <>
      {personal === undefined ? null : render(personal)}
      {personal !== undefined && teams.length > 0 ? divider : null}
      {teams.map((workspace) => render(workspace))}
    </>
  );
};

/** The switcher as a menu in the strip. */
export const WorkspaceMenu = (props: WorkspaceViewProps) => {
  const current = currentOf(props);
  if (current === undefined) return null;
  const elsewhere = elsewhereNeedingYouOf(props.workspaces, current.id);
  return (
    <MenubarMenu>
      <MenubarTrigger
        aria-label={labelOf(current, elsewhere)}
        className={MENU_TRIGGER}
      >
        <TriggerBody
          current={current}
          elsewhere={elsewhere}
          user={props.user}
        />
      </MenubarTrigger>
      <MenubarContent className={cn(FONT, "w-[17.5rem]")} collisionPadding={8}>
        <MenubarLabel className={cn(CAPS, "py-1")}>Workspaces</MenubarLabel>
        <MenubarRadioGroup onValueChange={props.onSelect} value={current.id}>
          <PersonalFirst
            divider={<MenubarSeparator className={SEPARATOR} />}
            render={(workspace) => (
              <MenubarRadioItem
                className={cn(CHECK_ROW, "h-9")}
                key={workspace.id}
                value={workspace.id}
              >
                <RowBody
                  current={workspace.id === current.id}
                  user={props.user}
                  workspace={workspace}
                />
              </MenubarRadioItem>
            )}
            workspaces={props.workspaces}
          />
        </MenubarRadioGroup>
        <MenubarSeparator className={SEPARATOR} />
        <MenubarItem
          className={cn(
            ACTION_ROW,
            props.onCreate === undefined && "h-auto items-start py-1.5",
          )}
          disabled={props.onCreate === undefined}
          onSelect={props.onCreate}
        >
          <Plus aria-hidden="true" className={ITEM_ICON} strokeWidth={1.5} />
          <CreateLabel offered={props.onCreate !== undefined} />
        </MenubarItem>
        <MenubarItem asChild className={ACTION_ROW}>
          <ShellLink href={settingsHref("workspace")}>
            <Settings
              aria-hidden="true"
              className={ITEM_ICON}
              strokeWidth={1.5}
            />
            Workspace settings
          </ShellLink>
        </MenubarItem>
      </MenubarContent>
    </MenubarMenu>
  );
};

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
