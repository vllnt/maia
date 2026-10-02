import { styled, Text, View } from "@tamagui/core";
import type { ReactNode } from "react";

import { Heading, InteractiveFrame, semanticLabelProps } from "../atoms";

import { formatCount, sectionLink } from "./count-label";

const SectionHeader = styled(View, {
  alignItems: "center",
  flexDirection: "row",
  gap: "$space2",
  minHeight: "$controlDefault",
  name: "MaiaListSectionHeader",
});

function AllLink({
  onPress,
  title,
  total,
}: {
  readonly onPress: () => void;
  readonly title: string;
  readonly total: number;
}) {
  const link = sectionLink(title, total);
  return (
    <InteractiveFrame label={link.label} onPress={onPress}>
      {({ focused, hovered }) => (
        <View
          borderColor={focused ? "$focusRing" : "transparent"}
          borderRadius="$control"
          borderWidth={2}
          justifyContent="center"
          minHeight="$controlDefault"
          paddingHorizontal="$space1"
        >
          <Text
            color="$foreground"
            fontFamily="$body"
            fontSize="$meta"
            textDecorationLine={hovered ? "underline" : "none"}
          >
            {link.text}
          </Text>
        </View>
      )}
    </InteractiveFrame>
  );
}

/**
 * A flat group heading with its total and an optional "All N ›" link, over
 * the group's rows. The heading stays flat; the rows carry the elevation.
 */
export function ListSection({
  children,
  onShowAll,
  title,
  total,
}: {
  readonly children?: ReactNode;
  /** Opens the whole group; absent when every row already shows. */
  readonly onShowAll?: () => void;
  readonly title: string;
  readonly total: number;
}) {
  return (
    <View gap="$space2" role="group" {...semanticLabelProps(title)}>
      <SectionHeader>
        <Heading
          color="$foreground"
          fontSize="$body"
          fontWeight="600"
          level={3}
          numberOfLines={1}
        >
          {title}
        </Heading>
        {onShowAll === undefined ? (
          <Text color="$mutedForeground" fontSize="$meta">
            {formatCount(total)}
          </Text>
        ) : (
          <AllLink onPress={onShowAll} title={title} total={total} />
        )}
      </SectionHeader>
      {children}
    </View>
  );
}
