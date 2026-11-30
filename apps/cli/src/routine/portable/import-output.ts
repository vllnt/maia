import { cell, formatRows } from "../../command-line/emit/index.js";

/** What `routine import` did, or would do, with one routine file. */
export type RoutineImportEntry = {
  readonly action:
    "conflict" | "create" | "created" | "duplicate" | "refused" | "unchanged";
  readonly collect?: number;
  readonly error?: { readonly code: string; readonly message: string };
  readonly file: string;
  readonly ignored?: readonly string[];
  readonly name: string;
  readonly nextFires?: readonly string[];
  readonly node: string;
  readonly routineId?: string;
};

/** The plan of an import, or its outcome: every file, in order. */
export type CliRoutineImport = {
  readonly command: "routine.import";
  readonly result: {
    readonly created: number;
    readonly entries: readonly RoutineImportEntry[];
    readonly unchanged: number;
  };
};

const importNote = ({ collect = 0, error, ignored = [] }: RoutineImportEntry) =>
  [
    ...(error === undefined ? [] : [`${error.code}: ${error.message}`]),
    ...(collect === 0
      ? []
      : [`collect: ${String(collect)} commands become agent steps`]),
    ...(ignored.length === 0 ? [] : [`ignored: ${ignored.join(", ")}`]),
  ].join("; ") || "-";

const importRow = (entry: RoutineImportEntry): string =>
  [
    cell(entry.file),
    entry.action,
    entry.node,
    entry.routineId ?? "-",
    entry.nextFires?.[0] ?? "-",
    cell(importNote(entry)),
  ].join("\t");

/** One line per file, then the counts; the credentials line says whose they are. */
export const formatRoutineImport = ({ result }: CliRoutineImport): string =>
  `${formatRows(result.entries, importRow, {
    empty: "No routine files.",
    headers: ["FILE", "ACTION", "NODE", "ROUTINE", "NEXT FIRE", "NOTE"],
  })}${String(result.created)} created, ${String(result.unchanged)} unchanged\ncredentials: the Node's own\n`;
