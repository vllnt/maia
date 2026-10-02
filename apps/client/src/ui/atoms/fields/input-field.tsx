import { getVariable, useTheme } from "@tamagui/core";
import type { ComponentProps, ComponentRef, Ref } from "react";

import { radius, space } from "../../theme";

import { TextField } from "./text-field";

/** The field instance a caller may focus. */
export type InputFieldHandle = ComponentRef<typeof TextField>;

export type InputFieldProps = Omit<
  ComponentProps<typeof TextField>,
  "ref" | "style"
> & {
  readonly inputRef?: Ref<InputFieldHandle>;
  readonly minHeight?: number;
};

/** A bordered text input in the current theme's colors. */
export function InputField({ inputRef, minHeight, ...props }: InputFieldProps) {
  const theme = useTheme();
  return (
    <TextField
      placeholderTextColor={getVariable(theme.mutedForeground)}
      {...props}
      ref={inputRef}
      style={{
        borderColor: getVariable(theme.input),
        borderRadius: radius.md,
        borderWidth: 1,
        color: getVariable(theme.foreground),
        minHeight,
        padding: space.space2,
      }}
    />
  );
}
