import { type CommandSpec, usageOf } from "./commands";

export type CommandMenuProps = {
  /** The highlighted row. */
  readonly active: number;
  /** The listbox id; the field points at it. */
  readonly id: string;
  readonly items: readonly CommandSpec[];
  readonly onPick: (spec: CommandSpec) => void;
};

/** The id of one row, so the field can name the highlighted one. */
export const optionIdOf = (menuId: string, spec: CommandSpec): string =>
  `${menuId}-${spec.name}`;

/**
 * The list of commands over the composer. The field keeps the focus: arrows
 * move the highlight and Enter or Tab picks, so a press on a row picks that row.
 */
export const CommandMenu = ({
  active,
  id,
  items,
  onPick,
}: CommandMenuProps) => (
  <ul
    aria-label="Commands"
    className="absolute inset-x-0 bottom-full z-10 m-0 mb-2 max-h-64 list-none overflow-y-auto rounded-[var(--shell-composer-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] p-1 shadow-lg"
    id={id}
    role="listbox"
  >
    {items.map((spec, index) => (
      <li key={spec.name} role="presentation">
        <button
          aria-selected={index === active}
          className="flex w-full items-baseline gap-x-3 rounded-md px-3 py-2 text-left text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] outline-none aria-selected:bg-[oklch(var(--shell-row-hover))] hover:bg-[oklch(var(--shell-row-hover))]"
          id={optionIdOf(id, spec)}
          onClick={() => {
            onPick(spec);
          }}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          role="option"
          tabIndex={-1}
          type="button"
        >
          <span className="shrink-0 font-[var(--shell-fw-medium)]">
            {usageOf(spec)}
          </span>
          <span className="min-w-0 truncate text-[oklch(var(--shell-text-secondary))]">
            {spec.summary}
          </span>
        </button>
      </li>
    ))}
  </ul>
);
