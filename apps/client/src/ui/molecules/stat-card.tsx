import { styled, Text, View } from "@tamagui/core";

import { semanticLabelProps } from "../atoms";

import { formatCount } from "./count-label";

const CardFrame = styled(View, {
  backgroundColor: "$card",
  borderColor: "$border",
  borderRadius: "$control",
  borderWidth: 1,
  flex: 1,
  justifyContent: "space-between",
  minWidth: 0,
  name: "MaiaStatCard",
  padding: "$space3",
  variants: {
    size: {
      compact: { minHeight: 76 },
      default: { minHeight: 128 },
    },
  } as const,
});

/**
 * One numeric statistic: a label and its metric, read as one. It sits flat
 * on its border, without the raised shadow that marks rows and buttons as
 * something to press.
 */
export function StatCard({
  label,
  size = "default",
  value,
}: {
  readonly label: string;
  /** `compact` for narrow layouts that stack cards above the list. */
  readonly size?: "compact" | "default";
  readonly value: number;
}) {
  const metric = formatCount(value);
  return (
    <CardFrame
      role="group"
      size={size}
      {...semanticLabelProps(`${label}: ${metric}`)}
    >
      <Text
        color="$mutedForeground"
        fontFamily="$body"
        fontSize="$meta"
        fontWeight="500"
        numberOfLines={1}
      >
        {label}
      </Text>
      <Text
        color="$foreground"
        fontFamily="$body"
        fontSize="$title"
        fontWeight="600"
        lineHeight="$title"
        numberOfLines={1}
      >
        {metric}
      </Text>
    </CardFrame>
  );
}
