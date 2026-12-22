"use client";

import { Fragment, useMemo, useState, useSyncExternalStore } from "react";

import { cn, Input, Tabs, TabsContent, TabsList, TabsTrigger } from "@vllnt/ui";
import { Search } from "lucide-react";

import { isDesktopApp, onViewportChange } from "../../../frame";
import { newSessionKeysOf } from "../../../topbar";
import {
  ActionButton,
  Block,
  countText,
  INPUT,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  TAB,
} from "../..";
import { EmptyState } from "../../states";

import {
  filterGroups,
  isApplePlatform,
  keyLabel,
  parseCombo,
  type Shortcut,
  shortcutCount,
  type ShortcutGroup,
  shortcutGroupsFor,
  type ShortcutTab,
  shortcutTabsOf,
  tabOf,
} from "./shortcuts";

const KEY =
  "inline-flex h-6 min-w-6 items-center justify-center rounded-[5px] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-bubble-bg))] px-1.5 font-mono text-[length:var(--shell-fs-meta)] leading-none text-[oklch(var(--shell-text-primary))]";

const unsubscribe = (): void => undefined;
const noSubscription = (): (() => void) => unsubscribe;

/** Whether this browser runs on an Apple platform; the server draws the other keys, the browser corrects it. */
const useApple = (): boolean =>
  useSyncExternalStore(
    noSubscription,
    () => isApplePlatform(navigator.platform),
    () => false,
  );

const notDesktop = () => false;

/** Whether the page runs in the Desktop app, where New Session answers Mod+N. */
const useDesktop = (): boolean =>
  useSyncExternalStore(onViewportChange, isDesktopApp, notDesktop);

/** One combo: its keys together, and a "then" between the steps of a sequence. */
const Combo = ({
  apple,
  combo,
}: {
  readonly apple: boolean;
  readonly combo: string;
}) => (
  <span className="inline-flex flex-wrap items-center gap-1">
    {parseCombo(combo).map((step, index) => (
      // A sequence may repeat a step, such as "g g": its place keys it.
      <Fragment key={`${String(index)}:${step.join("+")}`}>
        {index === 0 ? null : (
          <span className={cn(META_TEXT, MUTED)}>then</span>
        )}
        {step.map((key) => (
          <kbd className={KEY} key={key}>
            {keyLabel(key, apple)}
          </kbd>
        ))}
      </Fragment>
    ))}
  </span>
);

const ShortcutItem = ({
  apple,
  shortcut,
}: {
  readonly apple: boolean;
  readonly shortcut: Shortcut;
}) => (
  <Item className="flex flex-col gap-y-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-x-4">
    <div className="min-w-0">
      <p className={cn(ROW_TEXT, MEDIUM, PRIMARY)}>{shortcut.action}</p>
      {shortcut.detail === undefined ? null : (
        <p className={cn(META_TEXT, SECONDARY)}>{shortcut.detail}</p>
      )}
    </div>
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:justify-end">
      {shortcut.keys.map((combo, index) => (
        <Fragment key={combo}>
          {index === 0 ? null : (
            <span className={cn(META_TEXT, MUTED)}>or</span>
          )}
          <Combo apple={apple} combo={combo} />
        </Fragment>
      ))}
    </div>
  </Item>
);

const SearchBox = ({
  onChange,
  value,
}: {
  readonly onChange: (value: string) => void;
  readonly value: string;
}) => (
  <div className="relative">
    <Search
      aria-hidden="true"
      className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[oklch(var(--shell-text-muted))]"
      strokeWidth={1.5}
    />
    <Input
      aria-label="Search shortcuts"
      className={cn(INPUT, "pl-9")}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      placeholder="Search by action or key"
      type="search"
      value={value}
    />
  </div>
);

/** The groups that match, or the one empty state that says nothing does. */
const ShortcutResults = ({
  apple,
  groups,
  onClear,
  query,
}: {
  readonly apple: boolean;
  readonly groups: readonly ShortcutGroup[];
  readonly onClear: () => void;
  readonly query: string;
}) =>
  groups.length === 0 ? (
    <EmptyState
      action={<ActionButton onClick={onClear}>Clear search</ActionButton>}
      title={`No shortcuts match “${query.trim()}”`}
    >
      Check the spelling, or search for an action such as send or a key such as
      Esc.
    </EmptyState>
  ) : (
    <>
      {groups.map((group) => (
        <Block key={group.id} title={group.title}>
          {group.note === undefined ? null : (
            <p className={cn("px-4 py-2.5", ROW_TEXT, SECONDARY)}>
              {group.note}
            </p>
          )}
          {group.shortcuts.length === 0 ? null : (
            <ItemList>
              {group.shortcuts.map((shortcut) => (
                <ShortcutItem
                  apple={apple}
                  key={shortcut.action}
                  shortcut={shortcut}
                />
              ))}
            </ItemList>
          )}
        </Block>
      ))}
    </>
  );

/**
 * Every shortcut the app binds, grouped by where it works, with a search
 * over the words and keys and a tab for each group. The list comes from the
 * key maps themselves (`shortcutGroupsFor`).
 */
export const ShortcutsSection = () => {
  const apple = useApple();
  const desktop = useDesktop();
  const all = useMemo(
    () => shortcutGroupsFor(newSessionKeysOf(desktop)),
    [desktop],
  );
  const [tab, setTab] = useState<ShortcutTab>("all");
  const [query, setQuery] = useState("");
  const groups = filterGroups(all, tab, query);
  const searching = query.trim() !== "";
  return (
    <>
      <SearchBox onChange={setQuery} value={query} />
      <Tabs
        className="my-0"
        onValueChange={(value) => {
          setTab(tabOf(value, all));
        }}
        value={tab}
        variant="pill"
      >
        <TabsList
          aria-label="Shortcut groups"
          className="flex-wrap overflow-x-visible pb-1"
        >
          {shortcutTabsOf(all).map(({ id, title }) => (
            <TabsTrigger className={TAB} key={id} value={id}>
              {title}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent className="mt-4 space-y-6" value={tab}>
          <p
            className={cn(META_TEXT, MUTED, searching ? "" : "sr-only")}
            role="status"
          >
            {countText(shortcutCount(groups), "shortcut", "shortcuts")}
            {searching ? ` match “${query.trim()}”` : ""}
          </p>
          <ShortcutResults
            apple={apple}
            groups={groups}
            onClear={() => {
              setQuery("");
            }}
            query={query}
          />
        </TabsContent>
      </Tabs>
    </>
  );
};
