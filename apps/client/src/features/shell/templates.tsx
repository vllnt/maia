import { View } from "@tamagui/core";
import type { ReactNode } from "react";

import { ScrollSurface } from "../../ui/atoms";
import { StatCard } from "../../ui/molecules";
import { space } from "../../ui/theme";

import { useDensity } from "./app-shell";
import { COLUMNS, gutterFor } from "./layout";

/** The centered page column every template shares. */
function Page({
  children,
  scroll = false,
}: {
  readonly children: ReactNode;
  readonly scroll?: boolean;
}) {
  const density = useDensity();
  const gutter = space[gutterFor(density)];
  const content = (
    <View
      alignSelf="center"
      flex={scroll ? undefined : 1}
      maxWidth={COLUMNS.page + 2 * gutter}
      minHeight={0}
      paddingHorizontal={gutter}
      paddingTop="$space6"
      width="100%"
    >
      {children}
    </View>
  );
  return scroll ? (
    <ScrollSurface contentContainerStyle={{ flexGrow: 1 }} flex={1}>
      {content}
    </ScrollSurface>
  ) : (
    content
  );
}

/**
 * The grouped-list template: a list beside its statistics on wide pages;
 * on narrower ones, the statistics in a row above the list. The list owns
 * its height, so a page of rows fills it without scrolling.
 */
export function ListTemplate({
  aside,
  balanced = false,
  children,
}: {
  readonly aside?: ReactNode;
  /** Two equal columns, centered, as the Workspace page has. */
  readonly balanced?: boolean;
  readonly children: ReactNode;
}) {
  const density = useDensity();
  const wideList = balanced ? COLUMNS.aside : COLUMNS.main;
  const list = (
    <View
      flex={1}
      gap="$space3"
      maxWidth={density === "wide" ? wideList : undefined}
      minHeight={0}
      minWidth={0}
    >
      {children}
    </View>
  );
  return (
    <Page>
      {density === "wide" ? (
        <View
          alignSelf={balanced ? "center" : "stretch"}
          flex={1}
          flexDirection="row"
          gap="$space6"
          maxWidth={balanced ? 2 * COLUMNS.aside + space.space6 : undefined}
          minHeight={0}
          paddingTop={balanced ? "$space12" : 0}
          width="100%"
        >
          {list}
          {aside === undefined ? undefined : (
            <View
              flexBasis={balanced ? undefined : "38%"}
              flexGrow={balanced ? 1 : 0}
              flexShrink={1}
              maxWidth={COLUMNS.aside}
              minWidth={0}
            >
              {aside}
            </View>
          )}
        </View>
      ) : (
        <View flex={1} gap="$space6" minHeight={0}>
          {aside}
          {list}
        </View>
      )}
    </Page>
  );
}

export type Statistic = {
  readonly label: string;
  /** Kept on phones, where two cards fit above the list. */
  readonly primary?: boolean;
  readonly value: number;
};

/**
 * Raised numeric statistics: two per row beside a list, one row of four on a
 * portrait tablet, and the two primary ones on a phone.
 */
export function StatGrid({
  items: all,
}: {
  readonly items: readonly Statistic[];
}) {
  const density = useDensity();
  const items =
    density === "compact" ? all.filter((item) => item.primary === true) : all;
  const perRow = density === "medium" ? 4 : 2;
  const rows = Array.from(
    { length: Math.ceil(items.length / perRow) },
    (_, index) => items.slice(index * perRow, (index + 1) * perRow),
  );
  return (
    <View gap={density === "compact" ? "$space4" : "$space6"}>
      {rows.map((row) => (
        <View
          flexDirection="row"
          gap={density === "compact" ? "$space4" : "$space6"}
          key={row.map((item) => item.label).join("|")}
        >
          {row.map((item) => (
            <StatCard
              key={item.label}
              label={item.label}
              size={density === "compact" ? "compact" : "default"}
              value={item.value}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

/**
 * The list-detail template: the list on the left and the selected detail on
 * the right on wide pages; one at a time, list first, on narrower ones.
 */
export function SplitTemplate({
  detail,
  list,
  showDetail,
}: {
  readonly detail: ReactNode;
  readonly list: ReactNode;
  /** On narrow pages, whether the detail replaces the list. */
  readonly showDetail: boolean;
}) {
  const density = useDensity();
  if (density === "compact")
    return <Page scroll>{showDetail ? detail : list}</Page>;
  return (
    <Page scroll>
      <View flexDirection="row" gap="$space8">
        <View flexBasis={COLUMNS.split} flexShrink={0} gap="$space2">
          {list}
        </View>
        <View flex={1} minWidth={0}>
          {detail}
        </View>
      </View>
    </Page>
  );
}

/**
 * The detail template: one resource in the centered detail frame, its body
 * owning its columns (a summary beside a side panel on wide pages).
 */
export function DetailTemplate({
  children,
  scroll = false,
}: {
  readonly children: ReactNode;
  readonly scroll?: boolean;
}) {
  const wide = useDensity() === "wide";
  return (
    <Page scroll={scroll}>
      <View
        alignSelf="center"
        flex={scroll ? undefined : 1}
        maxWidth={COLUMNS.detail}
        minHeight={0}
        paddingTop={wide ? "$space12" : 0}
        width="100%"
      >
        {children}
      </View>
    </Page>
  );
}
