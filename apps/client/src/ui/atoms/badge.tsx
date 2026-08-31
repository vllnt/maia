import { styled, Text, View } from "@tamagui/core";
import type { ReactNode } from "react";

type BadgeTone = "danger" | "neutral" | "positive" | "warning";

const BadgeFrame = styled(View, {
  alignItems: "center",
  alignSelf: "flex-start",
  borderRadius: "$full",
  flexDirection: "row",
  minHeight: "$space6",
  name: "MaiaBadge",
  paddingHorizontal: "$space2",
  variants: {
    tone: {
      danger: { backgroundColor: "$diffRemoved" },
      neutral: { backgroundColor: "$muted" },
      positive: { backgroundColor: "$statusPositive" },
      warning: { backgroundColor: "$statusWarning" },
    },
  } as const,
});

const BadgeLabel = styled(Text, {
  fontFamily: "$body",
  fontSize: "$caption",
  fontWeight: "500",
  lineHeight: 16,
  name: "MaiaBadgeLabel",
  variants: {
    tone: {
      danger: { color: "$diffRemovedForeground" },
      neutral: { color: "$mutedForeground" },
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
