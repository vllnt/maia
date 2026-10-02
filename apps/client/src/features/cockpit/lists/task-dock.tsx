import { type ReactNode, useState } from "react";

import { MAX_TASK_BYTES } from "@maiaos/client-core/cockpit";

import { semanticLabelProps } from "../../../ui/atoms";
import { CommandDock } from "../../../ui/molecules";

/**
 * The list pages' command dock. Its text becomes the first message of a New
 * Session: sending opens the creation sheet with the task filled in, so the
 * same preview and confirmation apply and nothing reaches the Node here.
 */
export function TaskDock({
  onNewSession,
  secondary,
}: {
  readonly onNewSession: (text: string) => void;
  /** The dictation controls, between the field and the send action. */
  readonly secondary?: ReactNode;
}) {
  const [text, setText] = useState("");
  const submit = () => {
    onNewSession(text.trim());
    setText("");
  };
  return (
    <CommandDock
      field={{
        ...semanticLabelProps("Describe a task"),
        maxLength: MAX_TASK_BYTES,
        onChangeText: setText,
        onSubmitEditing: submit,
        placeholder: "Describe a task…",
        value: text,
      }}
      label="New Session"
      leading={{
        glyph: "plus",
        label: "New Session",
        onPress: () => {
          onNewSession("");
        },
      }}
      primary={{
        disabled: text.trim() === "",
        glyph: "arrowUp",
        label: "Start a Session with this task",
        onPress: submit,
      }}
      {...(secondary === undefined ? {} : { secondary })}
    />
  );
}
