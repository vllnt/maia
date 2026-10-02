import { styled, View } from "@tamagui/core";
import type { ReactNode } from "react";

import {
  IconButton,
  type IconGlyph,
  InputField,
  type InputFieldProps,
  semanticLabelProps,
} from "../atoms";
import { elevation } from "../theme";

const DockFrame = styled(View, {
  alignItems: "center",
  alignSelf: "center",
  backgroundColor: "$card",
  borderColor: "$border",
  borderRadius: "$window",
  borderWidth: 1,
  boxShadow: elevation.d3,
  flexDirection: "row",
  gap: "$space2",
  maxWidth: 680,
  minHeight: "$commandDock",
  name: "MaiaCommandDock",
  padding: "$space2",
  width: "100%",
});

export type DockAction = {
  readonly disabled?: boolean;
  readonly glyph: IconGlyph;
  readonly label: string;
  readonly onPress: () => void;
};

/**
 * The bottom command dock: an optional leading action, one text field, an
 * optional secondary slot (the dictation mic) and a round primary action.
 * The caller owns what the text and actions mean.
 */
export function CommandDock({
  field,
  label,
  leading,
  primary,
  secondary,
}: {
  /** The field's text, label, ID and handlers; the dock draws its surface. */
  readonly field: Omit<InputFieldProps, "variant">;
  /** Names the dock region for assistive technology. */
  readonly label: string;
  readonly leading?: DockAction;
  readonly primary: DockAction;
  /** Controls between the field and the primary action, such as dictation. */
  readonly secondary?: ReactNode;
}) {
  return (
    <DockFrame role="region" {...semanticLabelProps(label)}>
      {leading === undefined ? undefined : (
        <IconButton {...leading} variant="surface" />
      )}
      <View flex={1} minWidth={0}>
        <InputField {...field} variant="bare" />
      </View>
      {secondary}
      <IconButton {...primary} variant="primary" />
    </DockFrame>
  );
}
