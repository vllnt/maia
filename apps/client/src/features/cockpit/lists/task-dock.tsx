import { useState } from "react";

import { MAX_TASK_BYTES } from "@maiaos/client-core/cockpit";

import { semanticLabelProps } from "../../../ui/atoms";
import { CommandDock } from "../../../ui/molecules";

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
    <CommandDock
      field={{
        ...semanticLabelProps("Describe a task for a new Session"),
        maxLength: MAX_TASK_BYTES,
        onChangeText: setText,
        onSubmitEditing: submit,
        placeholder: "Describe a task…",
        value: text,
      }}
      label="New Session from a task"
      primary={{
        glyph: "arrowUp",
        label: "Start a New Session with this task",
        onPress: submit,
      }}
    />
  );
}
