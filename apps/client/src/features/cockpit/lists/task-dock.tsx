import { useState } from "react";

import { MAX_TASK_BYTES } from "@maiaos/client-core/cockpit";

import { semanticLabelProps } from "../../../ui/atoms";
import { DictationDock } from "../dictation";

import { keyboardSurface } from "..";

/**
 * The list views' command dock. Its text becomes the first message of a New
 * Session: sending opens the creation sheet with the task filled in, so the
 * same preview and confirmation apply and nothing reaches the Node here.
 */
export function TaskDock({
  onNewSession,
}: {
  readonly onNewSession: (text: string) => void;
}) {
  const [text, setText] = useState("");
  const submit = () => {
    onNewSession(text.trim());
    setText("");
  };
  return (
    <DictationDock
      field={{
        ...semanticLabelProps("Describe a task for a new Session"),
        maxLength: MAX_TASK_BYTES,
        // The composer surface lets the dictation keys reach this field.
        nativeID: keyboardSurface("composer"),
        onSubmitEditing: submit,
        placeholder: "Describe a task…",
      }}
      label="New Session from a task"
      onText={setText}
      primary={{
        glyph: "arrowUp",
        label: "Start a New Session with this task",
        onPress: submit,
      }}
      text={text}
    />
  );
}
