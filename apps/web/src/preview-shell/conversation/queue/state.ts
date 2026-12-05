import { useState } from "react";

import type { QueuedChange, QueuedMessage } from "../..";
import type { WriteOutcome } from "../../frame";

import type { QueueActions, QueuedRow, QueuedText } from "./row";

/** The queue's Node actions on one conversation; `onOutcome` hears whether the Node made the change. */
export type ConversationQueue = {
  readonly change: (
    queued: QueuedMessage,
    change: QueuedChange,
    onOutcome: (outcome: WriteOutcome) => void,
  ) => void;
  /** Reads one's whole text for an edit, since the queue lists its first 160 bytes. */
  readonly text: (turnId: string, onText: (text: QueuedText) => void) => void;
};

/** What a change left on one row until the next read of the queue. */
export type RowState = {
  readonly busy?: true;
  /** The new text, shown while the row still holds `revision`, the revision the person edited. */
  readonly edited?: { readonly revision: string; readonly text: string };
  /** It left the queue: removed or sent now. */
  readonly gone?: true;
  /** The Node's words on a change it did not make, shown while the row still holds `revision`. */
  readonly problem?: { readonly revision: string; readonly text: string };
};

const rowOf = (
  queued: QueuedMessage,
  state: RowState | undefined,
): readonly QueuedRow[] => {
  if (state === undefined) return [queued];
  if (state.gone === true) return [];
  const { busy, edited, problem } = state;
  return [
    {
      ...queued,
      ...(edited?.revision === queued.revision ? { text: edited.text } : {}),
      ...(busy === undefined ? {} : { busy }),
      ...(problem?.revision === queued.revision
        ? { problem: problem.text }
        : {}),
    },
  ];
};

/** The rows the queue shows: the Node's queue, with what each change left on its row. */
export const rowsOf = (
  queue: readonly QueuedMessage[],
  states: ReadonlyMap<string, RowState>,
): readonly QueuedRow[] =>
  queue.flatMap((queued) => rowOf(queued, states.get(queued.id)));

/** What a change's outcome leaves on its row. */
export const settled = (
  change: QueuedChange,
  queued: QueuedMessage,
  outcome: WriteOutcome,
): RowState => {
  if (outcome.status === "failed")
    return { problem: { revision: queued.revision, text: outcome.text } };
  if (change.kind !== "edit") return { gone: true };
  return { edited: { revision: queued.revision, text: change.text } };
};

const actionsOf = (
  port: ConversationQueue,
  change: (id: string, next: QueuedChange, revision?: string) => void,
): QueueActions => ({
  onEdit: (id, text, revision) => {
    change(id, { kind: "edit", text }, revision);
  },
  onPromote: (id) => {
    change(id, { kind: "promote" });
  },
  onReadText: port.text,
  onRemove: (id) => {
    change(id, { kind: "cancel" });
  },
});

/**
 * The queue over the composer, with Send now, Edit and Remove on each row.
 * A change waits on its row; the Node's words stay on a row it did not
 * change; a row sent now or removed leaves at once.
 */
export const useQueue = (
  queue: readonly QueuedMessage[],
  port: ConversationQueue | undefined,
): { readonly actions?: QueueActions; readonly rows: readonly QueuedRow[] } => {
  const [states, setStates] = useState<ReadonlyMap<string, RowState>>(
    new Map(),
  );
  const rows = rowsOf(queue, states);
  if (port === undefined) return { rows };
  const set = (id: string, state: RowState) => {
    setStates((current) => new Map(current).set(id, state));
  };
  const change = (id: string, next: QueuedChange, revision?: string) => {
    const found = queue.find((candidate) => candidate.id === id);
    if (found === undefined) return;
    const queued = { ...found, revision: revision ?? found.revision };
    set(id, { busy: true });
    port.change(queued, next, (outcome) => {
      set(id, settled(next, queued, outcome));
    });
  };
  return { actions: actionsOf(port, change), rows };
};
