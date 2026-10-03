import { useState } from "react";

import { MAX_TASK_BYTES } from "@maiaos/client-core/cockpit";

import { semanticLabelProps } from "../../../ui/atoms";
import { DictationDock } from "../dictation";
import { keyboardSurface } from "../provider";

/**
 * The list pages' command dock. Its text becomes the first message of a New
 * Session: sending opens the creation sheet with the task filled in, so the
 * same preview and confirmation apply and nothing reaches the Node here.
 */
export function TaskDock({
  onNewSession,
  onVoice,
}: {
  readonly onNewSession: (text: string) => void;
  /** Opens voice; the round action offers it while the field is empty. */
  readonly onVoice: () => void;
}) {
  const [text, setText] = useState("");
  const submit = () => {
    onNewSession(text.trim());
    setText("");
  };
  return (
    <DictationDock
      field={{
        ...semanticLabelProps("New Session task"),
        maxLength: MAX_TASK_BYTES,
        // The composer surface lets the dictation keys reach this field.
        nativeID: keyboardSurface("composer"),
        onSubmitEditing: submit,
        placeholder: "New Session…",
      }}
      label="New Session"
      leading={{
        glyph: "plus",
        label: "New Session",
        onPress: () => {
          onNewSession("");
        },
      }}
      onText={setText}
      primary={
        text.trim() === ""
          ? { glyph: "audioLines", label: "Voice", onPress: onVoice }
          : { glyph: "arrowUp", label: "Start Session", onPress: submit }
      }
      text={text}
    />
  );
}
