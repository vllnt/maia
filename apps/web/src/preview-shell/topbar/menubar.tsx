"use client";

import {
  cn,
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarLabel,
  MenubarMenu,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarSeparator,
  MenubarShortcut,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from "@vllnt/ui";
import { Check } from "lucide-react";
import { useTheme } from "next-themes";

import { MaiaMark } from "../maia-mark";
import { ShellLink as Link } from "../navigation";

import {
  type CommandId,
  formatShortcut,
  maiaMenu,
  type Menu,
  type MenuItem,
} from "./menus";
import {
  CAPS,
  CHECK_ROW,
  FONT,
  ITEM_ICON,
  MENU_TRIGGER,
  REASON,
  SEPARATOR,
  SHORTCUT,
  TEXT_PRIMARY,
} from "./styles";
import { THEMES } from "./user-menu";
import { WorkspaceMenu, type WorkspaceViewProps } from "./workspaces";

type Run = (id: CommandId) => void;

const keyOf = (item: MenuItem, index: number) => `${index}-${item.kind}`;

const Keys = ({
  isMac,
  keys,
}: {
  readonly isMac: boolean;
  readonly keys: readonly string[];
}) =>
  keys.length === 0 ? null : (
    <MenubarShortcut className={SHORTCUT}>
      {formatShortcut(keys, isMac)}
    </MenubarShortcut>
  );

/** Dark, light or system, kept by the theme provider. */
const ThemeSub = () => {
  const { setTheme, theme } = useTheme();
  return (
    <MenubarSub>
      <MenubarSubTrigger>Theme</MenubarSubTrigger>
      <MenubarSubContent className={FONT}>
        <MenubarRadioGroup onValueChange={setTheme} value={theme ?? "dark"}>
          {THEMES.map(({ Icon, label, value }) => (
            <MenubarRadioItem className={CHECK_ROW} key={value} value={value}>
              <Icon aria-hidden="true" className={ITEM_ICON} />
              {label}
              <Check
                aria-hidden="true"
                className="ml-auto h-4 w-4 opacity-0 group-data-[state=checked]:opacity-100"
              />
            </MenubarRadioItem>
          ))}
        </MenubarRadioGroup>
      </MenubarSubContent>
    </MenubarSub>
  );
};

/** One row of a menu, by kind: a command, a link, a heading, a separator or the theme choice. */
const Entry = ({
  isMac,
  item,
  run,
}: {
  readonly isMac: boolean;
  readonly item: MenuItem;
  readonly run: Run;
}) => {
  switch (item.kind) {
    case "command":
      return item.unavailable === undefined ? (
        <MenubarItem
          onSelect={() => {
            run(item.id);
          }}
        >
          {item.label}
          <Keys isMac={isMac} keys={item.keys} />
        </MenubarItem>
      ) : (
        <MenubarItem className="items-start" disabled>
          <span className="min-w-0">
            {item.label}
            <span className={REASON}>{item.unavailable}</span>
          </span>
          <Keys isMac={isMac} keys={item.keys} />
        </MenubarItem>
      );
    case "heading":
      return (
        <MenubarLabel className={cn(CAPS, "py-1")}>{item.label}</MenubarLabel>
      );
    case "link":
      return (
        <MenubarItem asChild>
          <Link href={item.href}>
            <span className="min-w-0 truncate">{item.label}</span>
            <Keys isMac={isMac} keys={item.keys} />
          </Link>
        </MenubarItem>
      );
    case "separator":
      return <MenubarSeparator className={SEPARATOR} />;
    case "theme":
      return <ThemeSub />;
  }
};

const Entries = ({
  isMac,
  items,
  run,
}: {
  readonly isMac: boolean;
  readonly items: readonly MenuItem[];
  readonly run: Run;
}) =>
  items.map((item, index) => (
    <Entry isMac={isMac} item={item} key={keyOf(item, index)} run={run} />
  ));

/** The context menus of the screen, each a name in the strip. */
const ContextMenus = ({
  isMac,
  menus,
  run,
}: {
  readonly isMac: boolean;
  readonly menus: readonly Menu[];
  readonly run: Run;
}) =>
  menus.map((menu) => (
    <MenubarMenu key={menu.id}>
      <MenubarTrigger className={MENU_TRIGGER}>{menu.label}</MenubarTrigger>
      <MenubarContent className={cn(FONT, "w-64")} collisionPadding={8}>
        <Entries isMac={isMac} items={menu.items} run={run} />
      </MenubarContent>
    </MenubarMenu>
  ));

/** Below `md` the context menus fold into the Maia menu as submenus. */
const FoldedMenus = ({
  isMac,
  menus,
  run,
}: {
  readonly isMac: boolean;
  readonly menus: readonly Menu[];
  readonly run: Run;
}) => (
  <div className="md:hidden">
    <MenubarSeparator className={SEPARATOR} />
    {menus.map((menu) => (
      <MenubarSub key={menu.id}>
        <MenubarSubTrigger>{menu.label}</MenubarSubTrigger>
        <MenubarSubContent className={cn(FONT, "w-64")}>
          <Entries isMac={isMac} items={menu.items} run={run} />
        </MenubarSubContent>
      </MenubarSub>
    ))}
  </div>
);

/**
 * The strip at the left of the bar, as in an OS menu bar: the Maia menu,
 * the Workspace switcher, then the context menus of the screen. A click opens
 * one; while one is open, hovering another opens it instead, and the left and
 * right arrow keys move between them. Below `md` the strip shows the Maia mark, whose
 * menu holds the context menus, and the Workspace switcher sits beside it as a
 * sheet (see `WorkspaceSheet`).
 */
/**
 * A dev build's `branch@0123456`: a long branch truncates, the commit after
 * `@` always shows (a branch name holds no `@`).
 */
const Checkout = ({ label }: { readonly label: string }) => {
  const at = label.lastIndexOf("@");
  return (
    <span
      className="ml-1.5 flex min-w-0 font-mono text-[length:var(--shell-fs-meta)] font-normal text-[oklch(var(--shell-text-secondary))] max-md:sr-only"
      data-testid="dev-checkout"
      title={label}
    >
      {at === -1 ? null : (
        <span className="max-w-40 truncate">{label.slice(0, at)}</span>
      )}
      <span className="shrink-0">{at === -1 ? label : label.slice(at)}</span>
    </span>
  );
};

export const MenuStrip = ({
  badge,
  checkout,
  isMac,
  menus,
  run,
  workspace,
}: {
  /** The channel badge beside `Maia` (`Nightly`, `Dev`); none on Stable. */
  readonly badge?: string;
  /** The checkout of a dev build (`branch@0123456`), after the badge. */
  readonly checkout?: string;
  readonly isMac: boolean;
  readonly menus: readonly Menu[];
  readonly run: Run;
  readonly workspace: WorkspaceViewProps;
}) => (
  <Menubar className="h-6 gap-0.5 space-x-0 rounded-none border-0 bg-transparent p-0">
    <MenubarMenu>
      <MenubarTrigger
        aria-label="Maia menu"
        className={cn(
          MENU_TRIGGER,
          "font-[var(--shell-fw-semibold)]",
          TEXT_PRIMARY,
        )}
      >
        <MaiaMark className="shrink-0 md:mr-1.5" size={16} />
        <span className="max-md:sr-only">Maia</span>
        {badge === undefined ? null : (
          <span
            className="ml-1.5 rounded-sm border border-[oklch(var(--shell-divider))] px-1 text-[length:var(--shell-fs-meta)] font-normal uppercase tracking-wide max-md:sr-only"
            data-testid="channel-badge"
          >
            {badge}
          </span>
        )}
        {checkout === undefined ? null : <Checkout label={checkout} />}
      </MenubarTrigger>
      <MenubarContent className={cn(FONT, "w-56")} collisionPadding={8}>
        <Entries isMac={isMac} items={maiaMenu()} run={run} />
        <FoldedMenus isMac={isMac} menus={menus} run={run} />
      </MenubarContent>
    </MenubarMenu>
    <span className="contents max-md:hidden">
      <WorkspaceMenu {...workspace} />
      <span
        aria-hidden="true"
        className="mx-1 h-3.5 w-px bg-[oklch(var(--shell-divider))]"
      />
      <ContextMenus isMac={isMac} menus={menus} run={run} />
    </span>
  </Menubar>
);
