import { styled, View } from "@tamagui/core";
import type { ReactNode } from "react";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Heading, semanticLabelProps } from "../../ui/atoms";
import { space } from "../../ui/theme";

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
  /** The command dock; `null` when the page brings its own. */
  readonly dock?: ReactNode;
  /** The scope switcher, or the back arrow on a page below another. */
  readonly leading: ReactNode;
  /** The quick navigation chips above the dock. */
  readonly nav?: ReactNode;
  /** Whether the title shows; it always names the main region. */
  readonly showTitle?: boolean;
  readonly title: string;
};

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
}: AppShellProps) {
  const insets = useSafeAreaInsets();
  const density = useDensity();
  const gutter = space[gutterFor(density)];
  return (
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
          {showTitle && density !== "compact" ? (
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
          ) : undefined}
        </HeaderSide>
        <View flex={1} />
        <HeaderSide>{actions}</HeaderSide>
      </HeaderRow>
      {showTitle && density === "compact" ? (
        <Heading
          color="$foreground"
          fontSize="$subhead"
          fontWeight="600"
          level={1}
          numberOfLines={1}
          paddingHorizontal={gutter}
          paddingTop="$space4"
        >
          {title}
        </Heading>
      ) : undefined}
      <View flex={1} minHeight={0} role="region" {...semanticLabelProps(title)}>
        {children}
      </View>
      {nav === undefined &&
      (dock === undefined || dock === null) ? undefined : (
        <Bottom paddingHorizontal={gutter} paddingTop="$space4">
          {nav}
          {dock}
        </Bottom>
      )}
    </View>
  );
}
