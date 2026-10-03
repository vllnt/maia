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
  onVoice,
  secondary,
}: {
  readonly onNewSession: (text: string) => void;
  /** Opens voice; the round action offers it while the field is empty. */
  readonly onVoice: () => void;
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
        ...semanticLabelProps("New Session task"),
        maxLength: MAX_TASK_BYTES,
        onChangeText: setText,
        onSubmitEditing: submit,
        placeholder: "New Session…",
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
      primary={
        text.trim() === ""
          ? { glyph: "audioLines", label: "Voice", onPress: onVoice }
          : { glyph: "arrowUp", label: "Start Session", onPress: submit }
      }
      {...(secondary === undefined ? {} : { secondary })}
    />
  );
}
