import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { Check, X } from "lucide-react";

import { ICON, IconButton } from "./buttons";
import type { QueueActions } from "./row";

/** The edit of one queued message: its whole text loading, then the text the person types. */
export type Editing =
  | {
      /** The revision the read found: the edit applies there, and never over a newer one. */
      readonly revision: string;
      readonly status: "ready";
      readonly text: string;
    }
  | { readonly status: "loading" };

/**
 * One row's edit: `start` reads the message's whole text into the field,
 * and a failed read leaves the row with the Node's words instead. A read
 * that lands after the person cancelled opens nothing.
 */
export const useEditing = (id: string, actions: QueueActions | undefined) => {
  const [editing, setEditing] = useState<Editing>();
  const [unread, setUnread] = useState<string>();
  const reading = useRef(0);
  const start = () => {
    if (actions === undefined) return;
    reading.current += 1;
    const read = reading.current;
    setUnread(undefined);
    setEditing({ status: "loading" });
    actions.onReadText(id, (outcome) => {
      if (read !== reading.current) return;
      if (outcome.status === "done") {
        setEditing({ ...outcome, status: "ready" });
        return;
      }
      setEditing(undefined);
      setUnread(outcome.text);
    });
  };
  const cancel = () => {
    reading.current += 1;
    setEditing(undefined);
  };
  const change = (text: string) => {
    setEditing((current) =>
      current?.status === "ready" ? { ...current, text } : current,
    );
  };
  const save = (text: string) => {
    if (actions === undefined || editing?.status !== "ready") return;
    cancel();
    actions.onEdit(id, text, editing.revision);
  };
  return { cancel, change, editing, save, start, unread };
};

/** Keys in the field: Enter saves, Shift+Enter breaks the line, Esc keeps the message as it stood. */
const keyOf =
  (
    text: string,
    ready: boolean,
    on: { onCancel: () => void; onSave: (text: string) => void },
  ) =>
  (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      on.onCancel();
    } else if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      ready
    ) {
      event.preventDefault();
      on.onSave(text);
    }
  };

/** The field that replaces a queued message's text, with Save and Cancel; it takes the focus once the text loads. */
export const QueuedEditor = ({
  editing,
  onCancel,
  onChange,
  onSave,
}: {
  readonly editing: Editing;
  readonly onCancel: () => void;
  readonly onChange: (text: string) => void;
  readonly onSave: (text: string) => void;
}) => {
  const field = useRef<HTMLTextAreaElement>(null);
  const loaded = editing.status === "ready";
  useEffect(() => {
    if (loaded) field.current?.focus();
  }, [loaded]);
  const text = loaded ? editing.text : "";
  const ready = loaded && text.trim() !== "";
  return (
    <>
      <textarea
        aria-label="Edit the queued message"
        className="min-h-[1.75rem] min-w-0 flex-1 resize-none bg-transparent text-[oklch(var(--shell-text-primary))] outline-none"
        disabled={!loaded}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onKeyDown={keyOf(text, ready, { onCancel, onSave })}
        placeholder={loaded ? "" : "Reading the message…"}
        ref={field}
        rows={Math.min(6, Math.max(1, text.split("\n").length))}
        value={text}
      />
      <IconButton
        disabled={!ready}
        label="Save the queued message"
        onPress={() => {
          onSave(text);
        }}
      >
        <Check {...ICON} />
      </IconButton>
      <IconButton label="Keep the queued message unchanged" onPress={onCancel}>
        <X {...ICON} />
      </IconButton>
    </>
  );
};
