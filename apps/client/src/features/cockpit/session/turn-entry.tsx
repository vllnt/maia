import type { TimelineTurn } from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import { Badge } from "../../../ui/atoms";
import { codeLabel } from "../lists";

const tone = (state: TimelineTurn["state"]) => {
  if (state === "completed") return "positive" as const;
  if (state === "failed" || state === "outcome-unknown")
    return "danger" as const;
  return "neutral" as const;
};

/** A muted author line over flat message text, as in a conversation. */
function Message({
  author,
  children,
  muted = false,
  status,
}: {
  readonly author: string;
  readonly children: string;
  readonly muted?: boolean;
  readonly status?: TimelineTurn["state"];
}) {
  return (
    <View gap="$space1">
      <View alignItems="center" flexDirection="row" gap="$space2">
        <Text color="$mutedForeground" fontSize="$meta">
          {author}
        </Text>
        {status === undefined ? undefined : (
          <Badge tone={tone(status)}>{codeLabel(status)}</Badge>
        )}
      </View>
      <Text
        color={muted ? "$mutedForeground" : "$foreground"}
        fontSize="$control"
        lineHeight="$control"
        userSelect="text"
      >
        {children}
      </Text>
    </View>
  );
}

/** One turn: the prompt as sent and the final reply once it settles. */
export function TurnEntry({ turn }: { readonly turn: TimelineTurn }) {
  return (
    <View gap="$space3" paddingVertical="$space2">
      <Message author={`You · ${turn.turnId}`}>{turn.inputText}</Message>
      <Message
        author="Session"
        muted={turn.responseText === undefined}
        status={turn.state}
      >
        {turn.responseText ??
          turn.failureReason ??
          "No final reply yet. Live items arrive with streaming (S12b)."}
      </Message>
    </View>
  );
}
