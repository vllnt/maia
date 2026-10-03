import { useState } from "react";

import type { LifecycleAction } from "@maiaos/client-core/cockpit";
import {
  queuedTurns,
  type SessionActions as Available,
  type SessionViewState,
} from "@maiaos/client-core/session-view";
import { Text, View } from "@tamagui/core";

import { Button, semanticLabelProps } from "../../../ui/atoms";
import { CommandDock } from "../../../ui/molecules";

import { noticeText } from "./notice";

export type ComposerActions = {
  readonly onDraft: (text: string) => void;
  readonly onInterrupt: () => void;
  readonly onLifecycle: (action: LifecycleAction) => void;
  readonly onRefresh: () => void;
  readonly onSend: () => void;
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

/**
 * The Session's controls: interrupt and wait on an open turn, then the
 * lifecycle actions the Node can take now. Each lifecycle action opens a
 * confirmation bound to the Session's revision.
 */
export function SessionActions({
  actions,
  available,
  state,
}: {
  readonly actions: ComposerActions;
  readonly available: Available;
  readonly state?: SessionViewState;
}) {
  const busy = state?.busy !== undefined;
  const { onInterrupt, onLifecycle, onRefresh, onWait } = actions;
  return (
    <View
      flexDirection="row"
      flexWrap="wrap"
      gap="$space2"
      role="group"
      {...semanticLabelProps("Session actions")}
    >
      {available.interrupt ? (
        <>
          <Button disabled={busy} onPress={onInterrupt}>
            Interrupt
          </Button>
          <Button disabled={busy || state?.waiting === true} onPress={onWait}>
            {state?.waiting === true ? "Waiting…" : "Wait for reply"}
          </Button>
        </>
      ) : undefined}
      {available.resume ? (
        <Button
          onPress={() => {
            onLifecycle("resume");
          }}
        >
          Resume
        </Button>
      ) : undefined}
      {available.archive ? (
        <Button
          onPress={() => {
            onLifecycle("archive");
          }}
        >
          Archive
        </Button>
      ) : undefined}
      <Button onPress={onRefresh} variant="ghost">
        Refresh
      </Button>
      {available.stop ? (
        <Button
          onPress={() => {
            onLifecycle("stop");
          }}
          variant="secondary"
        >
          Stop
        </Button>
      ) : undefined}
    </View>
  );
}

/** Turns the Node accepted that wait behind the running one. */
function Queued({ state }: { readonly state?: SessionViewState }) {
  const queued = queuedTurns(state?.turns ?? []);
  if (queued.length === 0) return null;
  return (
    <View gap="$space1" role="list" {...semanticLabelProps("Queued turns")}>
      {queued.map((turn) => (
        <Text
          color="$mutedForeground"
          fontSize="$meta"
          key={turn.turnId}
          numberOfLines={1}
          role="listitem"
        >
          {`Queued · ${turn.inputText}`}
        </Text>
      ))}
    </View>
  );
}

/**
 * The Session's command dock: queued turns, the draft and its send. The
 * last outcome sits above it as a polite status.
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
      <Queued {...(state === undefined ? {} : { state })} />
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
          placeholder: "Message…",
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
