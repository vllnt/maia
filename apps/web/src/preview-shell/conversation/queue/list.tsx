import { TONE_TEXT } from "../../settings";

import { RowButtons } from "./buttons";
import { QueuedEditor, useEditing } from "./editor";
import type { QueueActions, QueuedRow } from "./row";

const ROW =
  "flex min-w-0 flex-wrap items-center gap-x-2 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-2.5 py-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/** One queued message: its text, then Send now, Edit and Remove; Edit swaps the text for a field. */
const QueuedItem = ({
  actions,
  row,
}: {
  readonly actions?: QueueActions;
  readonly row: QueuedRow;
}) => {
  const { cancel, change, editing, save, start, unread } = useEditing(
    row.id,
    actions,
  );
  if (editing !== undefined)
    return (
      <li className={ROW}>
        <QueuedEditor
          editing={editing}
          onCancel={cancel}
          onChange={change}
          onSave={save}
        />
      </li>
    );
  const problem = unread ?? row.problem;
  return (
    <li className={`group ${ROW}`}>
      <span className="shrink-0 font-[var(--shell-fw-medium)]">Queued</span>
      <span
        className="min-w-0 flex-1 truncate text-[oklch(var(--shell-text-primary))]"
        title={row.text}
      >
        {row.text}
      </span>
      {problem === undefined ? null : (
        <span
          className={`order-last basis-full ${TONE_TEXT.broken}`}
          role="alert"
        >
          {problem}
        </span>
      )}
      {actions === undefined ? null : (
        <RowButtons
          busy={row.busy === true}
          onEdit={start}
          onPromote={() => {
            actions.onPromote(row.id);
          }}
          onRemove={() => {
            actions.onRemove(row.id);
          }}
          text={row.text}
        />
      )}
    </li>
  );
};

/** The messages waiting behind the running turn, over the composer, each with Send now, Edit and Remove. */
export const QueuedList = ({
  actions,
  rows,
}: {
  /** Absent shows the queue without its actions. */
  readonly actions?: QueueActions;
  readonly rows: readonly QueuedRow[];
}) =>
  rows.length === 0 ? null : (
    <ol
      aria-label={`${String(rows.length)} queued`}
      className="m-0 flex list-none flex-col gap-y-1 p-0 rounded-xl outline-none focus:ring-2 focus:ring-[oklch(var(--shell-text-primary))]"
      data-queued=""
      tabIndex={-1}
    >
      {rows.map((row) => (
        <QueuedItem actions={actions} key={row.id} row={row} />
      ))}
    </ol>
  );
