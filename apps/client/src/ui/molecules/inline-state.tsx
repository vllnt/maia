import { getVariable, styled, Text, useTheme, View } from "@tamagui/core";
import { ActivityIndicator } from "react-native";

import { Button } from "../atoms";

const StateFrame = styled(View, {
  alignItems: "center",
  flex: 1,
  gap: "$space4",
  justifyContent: "center",
  minHeight: 0,
  name: "MaiaInlineState",
  padding: "$space6",
});

/**
 * One short line, with a spinner while something loads or one action to
 * move on: the whole of a loading, empty or error state.
 */
export function InlineState({
  action,
  busy = false,
  text,
}: {
  readonly action?: { readonly label: string; readonly onPress: () => void };
  readonly busy?: boolean;
  readonly text: string;
}) {
  const theme = useTheme();
  return (
    <StateFrame>
      {busy ? (
        <ActivityIndicator color={getVariable(theme.mutedForeground)} />
      ) : undefined}
      <Text
        aria-live="polite"
        color={busy ? "$mutedForeground" : "$foreground"}
        fontFamily="$body"
        fontSize="$body"
        role="status"
        textAlign="center"
      >
        {text}
      </Text>
      {action === undefined ? undefined : (
        <Button
          onPress={() => {
            action.onPress();
          }}
          variant="primary"
        >
          {action.label}
        </Button>
      )}
    </StateFrame>
  );
}
