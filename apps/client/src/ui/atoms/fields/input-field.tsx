import { useState } from "react";

import { getVariable, useTheme } from "@tamagui/core";
import type { ComponentProps, ComponentRef, Ref } from "react";

import { controlSize, elevation, radius, space, type } from "../../theme";

import { TextField } from "./text-field";

/** The field instance a caller may focus. */
export type InputFieldHandle = ComponentRef<typeof TextField>;

export type InputFieldProps = Omit<
  ComponentProps<typeof TextField>,
  "ref" | "style"
> & {
  readonly inputRef?: Ref<InputFieldHandle>;
  readonly minHeight?: number;
  /**
   * `surface` is the raised search or form field; `bare` sits inside a host
   * that draws the surface, such as the command dock.
   */
  readonly variant?: "bare" | "surface";
};

/**
 * A 44 px text input in the current theme's colors. Focus draws the ink ring,
 * so the field stays identifiable beyond its subtle border.
 */
export function InputField({
  inputRef,
  minHeight,
  onBlur,
  onFocus,
  variant = "surface",
  ...props
}: InputFieldProps) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const surface = variant === "surface";
  return (
    <TextField
      placeholderTextColor={getVariable(theme.mutedForeground)}
      {...props}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      ref={inputRef}
      style={{
        backgroundColor: surface ? getVariable(theme.card) : "transparent",
        borderColor: getVariable(
          focused && surface ? theme.focusRing : theme.input,
        ),
        borderRadius: radius.control,
        borderWidth: surface ? 1 : 0,
        boxShadow: surface ? elevation.d1 : undefined,
        color: getVariable(theme.foreground),
        fontFamily: type.sans,
        fontSize: type.control,
        minHeight: minHeight ?? controlSize.default,
        paddingHorizontal: surface ? space.space3 : 0,
        paddingVertical: space.space2,
      }}
    />
  );
}
