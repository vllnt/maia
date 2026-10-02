import type { TimelineTurn } from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import { Badge } from "../../../ui/atoms";

const tone = (state: TimelineTurn["state"]) => {
  if (state === "completed") return "positive" as const;
  if (state === "failed" || state === "outcome-unknown")
    return "danger" as const;
  return "neutral" as const;
};

/** One turn: the prompt as sent and the final reply once it settles. */
export function TurnEntry({ turn }: { readonly turn: TimelineTurn }) {
  return (
    <View
      borderBottomColor="$border"
      borderBottomWidth={1}
      gap="$space1"
      paddingVertical="$space2"
    >
      <View flexDirection="row" gap="$space2">
        <Badge tone={tone(turn.state)}>{turn.state}</Badge>
        <Text color="$mutedForeground" fontSize="$caption">
          {turn.turnId}
        </Text>
      </View>
      <Text
        color="$foreground"
        fontSize="$bodySmall"
        fontWeight="600"
        userSelect="text"
      >
        {turn.inputText}
      </Text>
      <Text
        color={
          turn.responseText === undefined ? "$mutedForeground" : "$foreground"
        }
        fontSize="$bodySmall"
        userSelect="text"
      >
        {turn.responseText ??
          turn.failureReason ??
          "No final reply yet. Live items arrive with streaming (S12b)."}
      </Text>
    </View>
  );
}
