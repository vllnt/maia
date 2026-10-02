import { useState } from "react";

import type { SessionViewState } from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import { Button, semanticLabelProps } from "../../../ui/atoms";
import { CommandDock } from "../../../ui/molecules";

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

/** The Session's controls: interrupt and wait on an open turn, refresh, stop. */
export function SessionActions({
  actions,
  open,
  state,
}: {
  readonly actions: ComposerActions;
  readonly open: boolean;
  readonly state?: SessionViewState;
}) {
  const busy = state?.busy !== undefined;
  const { onInterrupt, onRefresh, onStop, onWait } = actions;
  return (
    <View
      flexDirection="row"
      flexWrap="wrap"
      gap="$space2"
      role="group"
      {...semanticLabelProps("Session actions")}
    >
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
  );
}

/**
 * The Session's command dock: the draft and its send. The last outcome sits
 * above it as a polite status.
 */
export function Composer({
  actions,
  state,
  surfaceId,
}: {
  readonly actions: Pick<ComposerActions, "onDraft" | "onSend">;
  readonly state?: SessionViewState;
  /** The keyboard-surface ID that lets mod+Enter send from this field. */
  readonly surfaceId: string;
}) {
  const [text, setText] = useDraftText(state?.draft ?? "");
  const busy = state?.busy !== undefined;
  const retry = state?.uncertainSend !== undefined;
  const notice = noticeText(state?.notice);
  return (
    <View gap="$space2">
      {notice === undefined ? undefined : (
        <Text
          color="$mutedForeground"
          fontSize="$meta"
          role="status"
          textAlign="center"
        >
          {notice}
        </Text>
      )}
      <CommandDock
        field={{
          ...semanticLabelProps("Message this Session"),
          multiline: true,
          nativeID: surfaceId,
          onChangeText: (next: string) => {
            setText(next);
            actions.onDraft(next);
          },
          placeholder: "Give an instruction… (mod+Enter sends)",
          value: text,
        }}
        label="Message composer"
        primary={{
          disabled: busy || (text.trim() === "" && !retry),
          glyph: "arrowUp",
          label: retry ? "Retry send" : "Send",
          onPress: actions.onSend,
        }}
      />
    </View>
  );
}
