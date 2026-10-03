import { type ReactNode, useState } from "react";

import { styled, View } from "@tamagui/core";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Heading, semanticLabelProps } from "../../ui/atoms";
import { space } from "../../ui/theme";

import { DockHost } from "./dock-slot";
import { type Density, densityFor, gutterFor } from "./layout";

/** The page density of the current window, for any page or template. */
export const useDensity = (): Density =>
  densityFor(useWindowDimensions().width);

const HeaderRow = styled(View, {
  alignItems: "center",
  flexDirection: "row",
  gap: "$space3",
  minHeight: "$controlDefault",
  name: "MaiaAppHeader",
});

const HeaderSide = styled(View, {
  alignItems: "center",
  flexDirection: "row",
  flexShrink: 0,
  gap: "$space3",
  name: "MaiaAppHeaderSide",
});

const Bottom = styled(View, {
  alignItems: "center",
  gap: "$space4",
  name: "MaiaAppShellBottom",
  width: "100%",
});

export type AppShellProps = {
  /** Contextual actions, then the search and account controls, on the right. */
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  /**
   * The command dock; `null` when the page brings its own through
   * `ShellDock`, which lands in the same place.
   */
  readonly dock?: ReactNode;
  /** The scope switcher, or the back arrow on a page below another. */
  readonly leading: ReactNode;
  /** The quick navigation chips above the dock. */
  readonly nav?: ReactNode;
  /**
   * Whether the title shows, on every width; it always names the main
   * region. A page whose scope switcher names it keeps it as a hidden
   * level-one heading.
   */
  readonly showTitle?: boolean;
  readonly title: string;
  /** Beside the title, such as the Session's status. */
  readonly titleAccessory?: ReactNode;
};

/**
 * The page's level-one heading when the scope switcher names the page:
 * kept for screen readers and heading navigation, drawn nowhere. The 1 px
 * clipped box is the standard visually hidden pattern; no token expresses it.
 */
function HiddenTitle({ title }: { readonly title: string }) {
  return (
    <Heading
      height={1}
      level={1}
      opacity={0}
      overflow="hidden"
      pointerEvents="none"
      position="absolute"
      width={1}
    >
      {title}
    </Heading>
  );
}

/** The page title and its accessory; phones stack them. */
function Title({
  accessory,
  compact,
  title,
}: {
  readonly accessory?: ReactNode;
  readonly compact: boolean;
  readonly title?: string;
}) {
  return (
    <View
      alignItems={compact ? "flex-start" : "center"}
      flexDirection={compact ? "column" : "row"}
      flexShrink={1}
      gap={compact ? "$space1" : "$space3"}
      minWidth={0}
    >
      {title === undefined ? undefined : (
        <Heading
          color="$foreground"
          flexShrink={1}
          fontSize="$body"
          fontWeight="600"
          level={1}
          numberOfLines={1}
        >
          {title}
        </Heading>
      )}
      {accessory === undefined ? undefined : (
        <View flexShrink={0}>{accessory}</View>
      )}
    </View>
  );
}

/**
 * The application frame from the Pencil core frames: a header with the
 * scope (or back) and the page title on the left and actions on the right,
 * one content region for a page template, and the quick navigation chips
 * above the command dock at the bottom.
 */
export function AppShell({
  actions,
  children,
  dock,
  leading,
  nav,
  showTitle = true,
  title,
  titleAccessory,
}: AppShellProps) {
  const insets = useSafeAreaInsets();
  const density = useDensity();
  const gutter = space[gutterFor(density)];
  const [pageDock, setPageDock] = useState<ReactNode>();
  return (
    <DockHost.Provider value={setPageDock}>
      <View
        backgroundColor="$background"
        flex={1}
        id="keyboard-surface-work"
        minHeight={0}
        paddingBottom={Math.max(gutter, insets.bottom)}
        paddingTop={Math.max(gutter, insets.top)}
      >
        <HeaderRow paddingHorizontal={gutter}>
          <HeaderSide flexShrink={1} minWidth={0}>
            {leading}
            <Title
              accessory={titleAccessory}
              compact={density === "compact"}
              {...(showTitle ? { title } : {})}
            />
            {showTitle ? undefined : <HiddenTitle title={title} />}
          </HeaderSide>
          <View flex={1} />
          <HeaderSide>{actions}</HeaderSide>
        </HeaderRow>
        <View
          flex={1}
          minHeight={0}
          role="region"
          {...semanticLabelProps(title)}
        >
          {children}
        </View>
        <Bottom paddingHorizontal={gutter} paddingTop="$space4">
          {nav}
          {dock}
          {pageDock === undefined || pageDock === null ? undefined : (
            <View width="100%">{pageDock}</View>
          )}
        </Bottom>
      </View>
    </DockHost.Provider>
  );
}
