import {
  dictationLocaleName,
  type DictationState,
} from "@maiaos/client-core/dictation";
import { Text, View } from "@tamagui/core";

import { prefersReducedMotion } from "../../../platform";
import { launchEffect } from "../../../platform/runtime";
import { Button, IconButton, type InputFieldProps } from "../../../ui/atoms";
import { CommandDock, type DockAction } from "../../../ui/molecules";

import type { DictationShared } from "./context";
import { localeShortName, micGlyph, ringStyle } from "./presentation";
import { useDictationDock } from "./use-dock";

/** A ring around the microphone that follows the input level. */
function LevelRing({ level }: { readonly level: number }) {
  const { opacity, scale } = ringStyle(level, prefersReducedMotion());
  return (
    <View
      borderColor="$foreground"
      borderRadius="$control"
      borderWidth={2}
      bottom={-3}
      left={-3}
      opacity={opacity}
      pointerEvents="none"
      position="absolute"
      right={-3}
      scale={scale}
      testID="dictation-level"
      top={-3}
    />
  );
}

/** The language toggle and the microphone, between the field and Send. */
function DictationControls({
  shared,
  state,
}: {
  readonly shared: DictationShared;
  readonly state: DictationState;
}) {
  const { locale, phase } = state;
  const listening = phase.kind === "listening";
  return (
    <View alignItems="center" flexDirection="row" gap="$space1">
      <Button
        accessibilityLabel={`Dictation language: ${dictationLocaleName(locale)}`}
        disabled={listening || phase.kind === "transcribing"}
        onPress={() => {
          launchEffect(shared.controller.cycleLocale);
        }}
        size="compact"
        variant="ghost"
      >
        {localeShortName(locale)}
      </Button>
      <View position="relative">
        {listening ? <LevelRing level={phase.level} /> : undefined}
        <IconButton
          disabled={phase.kind === "transcribing"}
          glyph={micGlyph(state)}
          label="Dictate"
          onPress={() => {
            shared.dock.current?.toggle();
          }}
          pressed={listening}
        />
      </View>
    </View>
  );
}

type Props = {
  /** The field's label, ID and handlers; dictation sets its text and caret. */
  readonly field: Omit<
    InputFieldProps,
    "onChangeText" | "readOnly" | "value" | "variant"
  >;
  readonly label: string;
  /** An action before the field, such as New Session. */
  readonly leading?: DockAction;
  readonly onText: (text: string) => void;
  readonly primary: DockAction;
  readonly text: string;
};

/**
 * A command dock with on-device dictation. Dictated text reaches the draft
 * the way typing does and leaves through the dock's own primary action.
 * A status line above says what dictation is doing.
 */
export function DictationDock({
  field,
  label,
  leading,
  onText,
  primary,
  text,
}: Props) {
  const { onSubmitEditing, ...shownField } = field;
  const { maxLength } = shownField;
  const dock = useDictationDock({
    ...(maxLength === undefined ? {} : { maxLength }),
    onText,
    text,
  });
  const { dictating, shared, state, status } = dock;
  return (
    <View gap="$space2" width="100%">
      {/* Mounted while empty, so screen readers announce each change. */}
      <Text
        aria-live="polite"
        color="$mutedForeground"
        display={status === undefined ? "none" : "flex"}
        fontSize="$meta"
        role="status"
        textAlign="center"
      >
        {status ?? ""}
      </Text>
      <CommandDock
        field={{
          ...shownField,
          ...dock.field,
          onChangeText: (next: string) => {
            // Typing clears a shown dictation error.
            if (state.phase.kind === "error" && shared !== undefined)
              launchEffect(shared.controller.dismiss);
            onText(next);
          },
          ...(dictating || onSubmitEditing === undefined
            ? {}
            : { onSubmitEditing }),
        }}
        label={label}
        {...(leading === undefined ? {} : { leading })}
        primary={{
          ...primary,
          disabled: primary.disabled === true || dictating,
        }}
        secondary={
          shared === undefined ? undefined : (
            <DictationControls shared={shared} state={state} />
          )
        }
      />
    </View>
  );
}
