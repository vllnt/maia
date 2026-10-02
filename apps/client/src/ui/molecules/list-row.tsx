import { getVariable, styled, Text, useTheme, View } from "@tamagui/core";
import type { Ref } from "react";
import type { View as NativeView } from "react-native";

import {
  type BadgeTone,
  Icon,
  type IconGlyph,
  InteractiveFrame,
} from "../atoms";
import { elevation, icon } from "../theme";

/** Rows are 48 px tall with an 8 px gap, so a list can skip measuring. */
export const LIST_ROW_PITCH = 56;

const RowFrame = styled(View, {
  alignItems: "center",
  backgroundColor: "$card",
  borderColor: "$border",
  borderRadius: "$control",
  borderWidth: 1,
  boxShadow: elevation.d1,
  flexDirection: "row",
  gap: "$space3",
  height: "$row",
  name: "MaiaListRow",
  paddingHorizontal: "$space4",
  variants: {
    /**
     * State changes the outline, not the fill, so every status label keeps
     * its contrast on the content surface.
     */
    visualState: {
      hover: { borderColor: "$mutedForeground" },
      pressed: { borderColor: "$foreground" },
      rest: {},
      selected: { borderColor: "$foreground", borderWidth: 2 },
    },
    withFocus: {
      true: { borderColor: "$focusRing", borderWidth: 2 },
    },
  } as const,
});

const StatusLabel = styled(Text, {
  flexShrink: 0,
  fontFamily: "$body",
  fontSize: "$meta",
  fontWeight: "500",
  name: "MaiaListRowStatus",
  numberOfLines: 1,
  variants: {
    tone: {
      danger: { color: "$statusNegativeForeground" },
      neutral: { color: "$mutedForeground" },
      positive: { color: "$statusPositiveForeground" },
      warning: { color: "$statusWarningForeground" },
    },
  } as const,
});

export type ListRowProps = {
  /** Short secondary text after the title, such as an exact ID. */
  readonly detail?: string;
  readonly focusRef?: Ref<NativeView>;
  readonly glyph?: IconGlyph;
  /** The full accessible name; screen readers hear it instead of the parts. */
  readonly label: string;
  readonly onPress: () => void;
  readonly selected?: boolean;
  /** The state word on the right; color repeats it, never replaces it. */
  readonly status?: { readonly label: string; readonly tone: BadgeTone };
  readonly title: string;
};

const visualStateFor = (state: {
  readonly hovered: boolean;
  readonly pressed: boolean;
  readonly selected: boolean;
}) => {
  if (state.pressed) return "pressed";
  if (state.selected) return "selected";
  return state.hovered ? "hover" : "rest";
};

/** One actionable list row: a raised 48 px surface with title and state. */
export function ListRow({
  detail,
  focusRef,
  glyph,
  label,
  onPress,
  selected = false,
  status,
  title,
}: ListRowProps) {
  const theme = useTheme();
  return (
    <InteractiveFrame
      focusRef={focusRef}
      label={label}
      onPress={onPress}
      role="button"
    >
      {({ focused, hovered, pressed }) => (
        <RowFrame
          visualState={visualStateFor({ hovered, pressed, selected })}
          withFocus={focused}
        >
          {glyph === undefined ? undefined : (
            <Icon
              color={getVariable(theme.mutedForeground)}
              glyph={glyph}
              size={icon.default}
            />
          )}
          <Text
            color="$foreground"
            flexShrink={1}
            fontFamily="$body"
            fontSize="$control"
            fontWeight="600"
            numberOfLines={1}
            textAlign="left"
          >
            {title}
          </Text>
          <Text
            color="$mutedForeground"
            flex={1}
            fontFamily="$mono"
            fontSize="$meta"
            numberOfLines={1}
            textAlign="left"
          >
            {detail ?? ""}
          </Text>
          {status === undefined ? undefined : (
            <StatusLabel tone={status.tone}>{status.label}</StatusLabel>
          )}
          <Icon
            color={getVariable(theme.mutedForeground)}
            glyph="chevronRight"
            size={icon.compact}
          />
        </RowFrame>
      )}
    </InteractiveFrame>
  );
}
