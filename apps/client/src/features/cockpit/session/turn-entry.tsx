import type { TimelineTurn } from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import { Badge } from "../../../ui/atoms";
import { codeLabel } from "../lists";

/** A reply shows its state when it failed, stopped or is uncertain. */
const UNUSUAL = new Set<TimelineTurn["state"]>([
  "failed",
  "interrupted",
  "outcome-unknown",
]);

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
        {status === undefined || !UNUSUAL.has(status) ? undefined : (
          <Badge tone="danger">{codeLabel(status)}</Badge>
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
export function TurnEntry({
  author,
  turn,
}: {
  /** Who replies: the executor's product name. */
  readonly author: string;
  readonly turn: TimelineTurn;
}) {
  return (
    <View gap="$space3" paddingVertical="$space2">
      <Message author="You">{turn.inputText}</Message>
      <Message
        author={author}
        muted={turn.responseText === undefined}
        status={turn.state}
      >
        {turn.responseText ?? turn.failureReason ?? "Working…"}
      </Message>
    </View>
  );
}
