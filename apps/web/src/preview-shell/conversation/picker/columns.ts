import type { ColumnRows, PanelColumn, PanelRows } from "./keys";
import type { PickerItem, PickerSection, PickerSectionId } from "./rules";

/** One row of a column: a choice that changes this Session, or one that starts a new Session (`session.switch`) and reads "New Session with…". */
export type ColumnRow = {
  readonly act: "change" | "switch";
  readonly item: PickerItem;
  readonly kind: PickerSectionId;
};

/** A column: its rows, top to bottom, and the one-line reason its rows cannot change. */
export type Column = {
  readonly note?: string;
  readonly rows: readonly ColumnRow[];
};

/** What the panel shows: the three columns, and the sections its footer lists. */
export type PanelLayout = {
  readonly columns: Readonly<Record<PanelColumn, Column>>;
  readonly footer: readonly PickerSection[];
  /** The Model section's Other model field, on a new Session of a vendor CLI. */
  readonly other?: PickerSection["other"];
};

const COLUMN_OF: Readonly<Partial<Record<PickerSectionId, PanelColumn>>> = {
  effort: "effort",
  executor: "harness",
  model: "model",
};

/** The rows whose name or id holds the typed text, case-insensitive; an empty search keeps them all. */
const matching = (column: Column, query: string): Column => {
  const needle = query.trim().toLowerCase();
  if (needle === "") return column;
  return {
    ...column,
    rows: column.rows.filter(
      ({ item }) =>
        item.label.toLowerCase().includes(needle) ||
        item.value.toLowerCase().includes(needle),
    ),
  };
};

const columnOf = (
  section: PickerSection | undefined,
  canSwitch: boolean,
): Column => {
  if (section === undefined) return { rows: [] };
  return {
    ...(section.note === undefined ? {} : { note: section.note }),
    rows: [
      ...section.items.map((item): ColumnRow => ({
        act: "change",
        item,
        kind: section.id,
      })),
      ...(canSwitch ? (section.switches?.items ?? []) : []).map(
        (item): ColumnRow => ({
          act: "switch",
          item,
          kind: section.id,
        }),
      ),
    ],
  };
};

/**
 * The picker's sections as its panel lays them out: the executor as the
 * harness rail, the models the search leaves, the efforts, and every other
 * section (access, machine, where it runs) in the footer. A started
 * Session's other harnesses and models read "New Session with…".
 */
export const panelLayoutOf = (
  sections: readonly PickerSection[],
  query: string,
  canSwitch = true,
): PanelLayout => {
  const find = (id: PickerSectionId) =>
    sections.find((section) => section.id === id);
  const model = find("model");
  return {
    columns: {
      effort: columnOf(find("effort"), canSwitch),
      harness: columnOf(find("executor"), canSwitch),
      model: matching(columnOf(model, canSwitch), query),
    },
    footer: sections.filter(({ id }) => COLUMN_OF[id] === undefined),
    ...(model?.other === undefined ? {} : { other: model.other }),
  };
};

const rowsOf = ({ rows }: Column): ColumnRows => ({
  checked: rows.findIndex(({ act, item }) => act === "change" && item.checked),
  enabled: rows.map(({ item }) => !item.disabled),
});

/** What the keys read of each column. */
export const panelRowsOf = (layout: PanelLayout): PanelRows => ({
  effort: rowsOf(layout.columns.effort),
  harness: rowsOf(layout.columns.harness),
  model: rowsOf(layout.columns.model),
});
