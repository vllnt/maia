import { itemKeyOf, type MenuItem, summaryOf, usageOf } from "./commands";

export type CommandMenuProps = {
  /** The highlighted row. */
  readonly active: number;
  /** The executor's name over its commands: "Claude Code" or "Codex". */
  readonly group?: string;
  /** The listbox id; the field points at it. */
  readonly id: string;
  readonly items: readonly MenuItem[];
  readonly onPick: (item: MenuItem) => void;
};

/** The id of one row, so the field can name the highlighted one. */
export const optionIdOf = (menuId: string, item: MenuItem): string =>
  `${menuId}-${itemKeyOf(item)}`;

const ROW =
  "flex w-full items-baseline gap-x-3 rounded-md px-3 py-2 text-left text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] outline-none aria-selected:bg-[oklch(var(--shell-row-hover))] hover:bg-[oklch(var(--shell-row-hover))] aria-disabled:cursor-not-allowed aria-disabled:text-[oklch(var(--shell-text-secondary))]";

const isRefused = (item: MenuItem) =>
  item.kind === "harness" && item.entry.class === "refused";

/** One row. A refused executor command shows its words and takes no pick. */
const Row = ({
  active,
  id,
  item,
  onPick,
}: {
  readonly active: boolean;
  readonly id: string;
  readonly item: MenuItem;
  readonly onPick: (item: MenuItem) => void;
}) => {
  const refused = isRefused(item);
  return (
    <li role="presentation">
      <button
        aria-disabled={refused ? true : undefined}
        aria-selected={active}
        className={ROW}
        id={optionIdOf(id, item)}
        onClick={() => {
          onPick(item);
        }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        role="option"
        tabIndex={-1}
        type="button"
      >
        <span
          className="max-w-[50%] shrink-0 truncate font-[var(--shell-fw-medium)]"
          title={usageOf(item)}
        >
          {usageOf(item)}
        </span>
        <span
          className={`min-w-0 text-[oklch(var(--shell-text-secondary))] ${refused ? "" : "truncate"}`}
        >
          {summaryOf(item)}
        </span>
      </button>
    </li>
  );
};

/**
 * The list of commands over the composer: Maia's own, then the Session
 * executor's under its name. The field keeps the focus: arrows move the
 * highlight and Enter or Tab picks, so a press on a row picks that row.
 */
export const CommandMenu = ({
  active,
  group,
  id,
  items,
  onPick,
}: CommandMenuProps) => {
  const own = items.filter(({ kind }) => kind === "app");
  const executor = items.filter(({ kind }) => kind === "harness");
  const rowOf = (item: MenuItem, index: number) => (
    <Row
      active={index === active}
      id={id}
      item={item}
      key={itemKeyOf(item)}
      onPick={onPick}
    />
  );
  return (
    <ul
      aria-label="Commands"
      className="absolute inset-x-0 bottom-full z-10 m-0 mb-2 max-h-64 list-none overflow-y-auto rounded-[var(--shell-composer-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] p-1 shadow-lg"
      id={id}
      role="listbox"
    >
      {own.map((item, index) => rowOf(item, index))}
      {executor.length === 0 ? null : (
        <li aria-labelledby={`${id}-group`} role="group">
          <div
            className="px-3 pb-1 pt-2 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))]"
            id={`${id}-group`}
          >
            {group ?? "Executor"}
          </div>
          <ul className="m-0 list-none p-0" role="presentation">
            {executor.map((item, index) => rowOf(item, own.length + index))}
          </ul>
        </li>
      )}
    </ul>
  );
};
