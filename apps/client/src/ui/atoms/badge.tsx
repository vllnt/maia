import { styled, Text, View } from "@tamagui/core";
import type { ReactNode } from "react";

export type BadgeTone = "danger" | "neutral" | "positive" | "warning";

/** A status pill: soft tone fill, its contrasting text, never color alone. */
const BadgeFrame = styled(View, {
  alignItems: "center",
  alignSelf: "flex-start",
  borderRadius: "$label",
  flexDirection: "row",
  flexShrink: 0,
  gap: "$space1",
  minHeight: 28,
  name: "MaiaBadge",
  paddingHorizontal: "$space2",
  variants: {
    tone: {
      danger: { backgroundColor: "$statusNegative" },
      neutral: { backgroundColor: "$muted" },
      positive: { backgroundColor: "$statusPositive" },
      warning: { backgroundColor: "$statusWarning" },
    },
  } as const,
});

const BadgeLabel = styled(Text, {
  fontFamily: "$body",
  fontSize: "$meta",
  fontWeight: "500",
  lineHeight: "$meta",
  name: "MaiaBadgeLabel",
  numberOfLines: 1,
  variants: {
    tone: {
      danger: { color: "$statusNegativeForeground" },
      neutral: { color: "$foreground" },
      positive: { color: "$statusPositiveForeground" },
      warning: { color: "$statusWarningForeground" },
    },
  } as const,
});

export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: BadgeTone;
}) {
  return (
    <BadgeFrame tone={tone}>
      <BadgeLabel tone={tone}>{children}</BadgeLabel>
    </BadgeFrame>
  );
}
