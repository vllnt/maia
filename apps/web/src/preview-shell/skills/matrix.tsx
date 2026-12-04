"use client";

import { cn } from "@vllnt/ui";

import {
  Block,
  CAPS_TEXT,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../settings";
import { StatusChip } from "../settings";

import type { SyncMatrix } from "./model";

/** A CLI cell the Node does not read yet. */
const NOT_READ = "Not read yet";

const HEAD = cn("px-4 py-2 text-left", CAPS_TEXT, SECONDARY);

/** At `md` and up: a table, the set's state then one column per CLI. */
const MatrixTable = ({ matrix }: { readonly matrix: SyncMatrix }) => (
  <div className="hidden overflow-x-auto md:block">
    <table className={cn("w-full border-collapse", ROW_TEXT)}>
      <thead>
        <tr className="border-b border-[oklch(var(--shell-divider))]">
          <th className={HEAD} scope="col">
            Skill
          </th>
          <th className={HEAD} scope="col">
            Set on the Node
          </th>
          {matrix.columns.map(({ id, label }) => (
            <th className={HEAD} key={id} scope="col">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-[oklch(var(--shell-divider))]">
        {matrix.rows.map((row) => (
          <tr key={row.name}>
            <th
              className={cn("px-4 py-2 text-left", MEDIUM, PRIMARY)}
              scope="row"
            >
              {row.name}
            </th>
            <td className="px-4 py-2">
              <StatusChip tone={row.set.tone}>{row.set.text}</StatusChip>
            </td>
            {row.cells.map((cell, index) => (
              <td
                className={cn("px-4 py-2", META_TEXT, MUTED)}
                key={matrix.columns[index]?.id ?? index}
              >
                {cell.kind === "known" ? (
                  <StatusChip tone={cell.badge.tone}>
                    {cell.badge.text}
                  </StatusChip>
                ) : (
                  NOT_READ
                )}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** Below `md`: a card per Skill, the set's state and what the CLI columns wait on. */
const MatrixCards = ({ matrix }: { readonly matrix: SyncMatrix }) => (
  <ul className="divide-y divide-[oklch(var(--shell-divider))] md:hidden">
    {matrix.rows.map((row) => {
      const [first] = row.cells;
      return (
        <li
          className="flex min-h-11 items-center justify-between gap-x-3 px-4 py-2.5"
          key={row.name}
        >
          <span className={cn("min-w-0 truncate", ROW_TEXT, MEDIUM, PRIMARY)}>
            {row.name}
            <span className={cn("block truncate", META_TEXT, MUTED)}>
              {matrix.columns.length} CLIs:{" "}
              {first?.kind === "unknown" ? NOT_READ : "read"}
            </span>
          </span>
          <StatusChip tone={row.set.tone}>{row.set.text}</StatusChip>
        </li>
      );
    })}
  </ul>
);

/**
 * The sync matrix of this machine: CLIs as columns at `md` and up, a card
 * per Skill below. The set column is the Node's answer; the CLI cells say
 * the Node does not read each CLI's own copy yet.
 */
export const Matrix = ({ matrix }: { readonly matrix: SyncMatrix }) => (
  <Block count={matrix.rows.length} title={`Sync on ${matrix.machine}`}>
    {matrix.columns.length === 0 ? (
      <p className={cn("px-4 py-2.5", ROW_TEXT, MUTED)}>
        The Node found no CLI on this machine, or did not answer.
      </p>
    ) : null}
    <MatrixTable matrix={matrix} />
    <MatrixCards matrix={matrix} />
    <p
      className={cn(
        "border-t border-[oklch(var(--shell-divider))] px-4 py-2",
        META_TEXT,
        MUTED,
      )}
    >
      Each CLI&apos;s own copy and the same set on your other machines
      aren&apos;t shown yet.
    </p>
  </Block>
);
