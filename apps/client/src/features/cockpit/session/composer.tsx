import { useState } from "react";

import type { SessionViewState } from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import { Button, InputField, semanticLabelProps } from "../../../ui/atoms";

import { noticeText } from "./notice";

export type ComposerActions = {
  readonly onDraft: (text: string) => void;
  readonly onInterrupt: () => void;
  readonly onRefresh: () => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
  readonly onWait: () => void;
};

/** Keeps the field's text in step with the view's in-memory draft. */
const useDraftText = (draft: string) => {
  const [text, setText] = useState(draft);
  const [seen, setSeen] = useState(draft);
  if (draft !== seen) {
    setSeen(draft);
    setText(draft);
  }
  return [text, setText] as const;
};

export function Composer({
  actions,
  open,
  state,
  surfaceId,
}: {
  readonly actions: ComposerActions;
  readonly open: boolean;
  readonly state?: SessionViewState;
  /** The keyboard-surface ID that lets mod+Enter send from this field. */
  readonly surfaceId: string;
}) {
  const { onDraft, onInterrupt, onRefresh, onSend, onStop, onWait } = actions;
  const [text, setText] = useDraftText(state?.draft ?? "");
  const busy = state?.busy !== undefined;
  const retry = state?.uncertainSend !== undefined;
  const notice = noticeText(state?.notice);
  return (
    <View gap="$space2">
      {notice === undefined ? undefined : (
        <Text color="$mutedForeground" fontSize="$caption" role="status">
          {notice}
        </Text>
      )}
      <InputField
        {...semanticLabelProps("Message this Session")}
        minHeight={72}
        multiline
        nativeID={surfaceId}
        onChangeText={(next) => {
          setText(next);
          onDraft(next);
        }}
        placeholder="Message this Session (mod+Enter sends)"
        value={text}
      />
      <View flexDirection="row" flexWrap="wrap" gap="$space2">
        <Button
          disabled={busy || (text.trim() === "" && !retry)}
          onPress={onSend}
          variant="primary"
        >
          {retry ? "Retry send" : "Send"}
        </Button>
        <Button disabled={!open || busy} onPress={onInterrupt}>
          Interrupt
        </Button>
        <Button
          disabled={!open || busy || state?.waiting === true}
          onPress={onWait}
        >
          {state?.waiting === true ? "Waiting…" : "Wait"}
        </Button>
        <Button onPress={onRefresh} variant="ghost">
          Refresh
        </Button>
        <Button onPress={onStop} variant="danger">
          Stop Session
        </Button>
      </View>
    </View>
  );
}
