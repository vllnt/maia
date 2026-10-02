import { styled, View } from "@tamagui/core";
import type { ComponentRef, ReactNode, Ref } from "react";

import { Heading, IconButton } from "../atoms";

const HeaderRow = styled(View, {
  alignItems: "center",
  flexDirection: "row",
  gap: "$space2",
  minHeight: "$controlDefault",
  minWidth: 0,
  name: "MaiaViewHeader",
});

/**
 * The shared view header: an optional back control, the current view's
 * title, and trailing actions such as search, creation or the account.
 */
export function ViewHeader({
  backLabel = "Back",
  children,
  headingLevel = 2,
  headingRef,
  onBack,
  title,
}: {
  readonly backLabel?: string;
  /** Trailing actions, right-aligned. */
  readonly children?: ReactNode;
  readonly headingLevel?: 2 | 3;
  /** Lets a view move focus to its title when it opens. */
  readonly headingRef?: Ref<ComponentRef<typeof Heading>>;
  readonly onBack?: () => void;
  readonly title: string;
}) {
  return (
    <HeaderRow>
      {onBack === undefined ? undefined : (
        <IconButton
          glyph="arrowLeft"
          label={backLabel}
          onPress={onBack}
          variant="surface"
        />
      )}
      <Heading
        color="$foreground"
        flex={1}
        fontSize="$control"
        fontWeight="600"
        level={headingLevel}
        minWidth={0}
        numberOfLines={1}
        ref={headingRef}
        tabIndex={-1}
      >
        {title}
      </Heading>
      {children === undefined ? undefined : (
        <View alignItems="center" flexDirection="row" gap="$space2">
          {children}
        </View>
      )}
    </HeaderRow>
  );
}
