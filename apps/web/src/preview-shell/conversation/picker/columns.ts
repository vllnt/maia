import { type Favorite, favoriteId } from "./remember";
import {
  DEFAULT_MODEL,
  executorIn,
  modelAccountOf,
  modelSection,
  type PickerItem,
  type PickerSection,
  type pickerSections,
} from "./rules";

export type ModelRow = {
  readonly harness: PickerItem;
  readonly id: string;
  readonly item: PickerItem;
  readonly listed: boolean;
  readonly switches: boolean;
  readonly target: Favorite;
};

export type PickerContext = Parameters<typeof pickerSections>[0];

export const sectionOf = (
  sections: readonly PickerSection[],
  id: PickerSection["id"],
) => sections.find((section) => section.id === id);

const itemsOf = (section?: PickerSection, canSwitch = true) => [
  ...(section?.items ?? []),
  ...(canSwitch ? (section?.switches?.items ?? []) : []),
];

export const harnessesOf = (
  sections: readonly PickerSection[],
  canSwitch: boolean,
) => itemsOf(sectionOf(sections, "executor"), canSwitch);

const rowOf = (
  model: PickerItem,
  harness: PickerItem,
  offer: {
    readonly current: boolean;
    readonly executor: ReturnType<typeof executorIn>;
    readonly switches: boolean;
  },
): ModelRow => {
  const { current, executor, switches } = offer;
  const connectionId = modelAccountOf(executor, model.value);
  const target = {
    ...(connectionId === undefined ? {} : { connectionId }),
    executor: harness.value,
    model: model.value,
  };
  return {
    harness,
    id: favoriteId(target),
    item: {
      ...model,
      checked: current && model.checked,
      disabled: model.disabled || (!current && harness.disabled),
    },
    listed: executor?.models.includes(model.value) === true,
    switches,
    target,
  };
};

const rowsOf = (
  context: PickerContext,
  harness: PickerItem,
  offer: {
    readonly canSwitch: boolean;
    readonly sections: readonly PickerSection[];
  },
) => {
  const { canSwitch, sections } = offer;
  const executor = executorIn(context.options, harness.value);
  const current = harness.value === context.choice.executor;
  const section = current
    ? sectionOf(sections, "model")
    : modelSection(executor, { changeable: true, phase: "new" });
  const offered = itemsOf(section, canSwitch);
  const models =
    section === undefined && !current && canSwitch
      ? [{ ...harness, label: "Default model", value: DEFAULT_MODEL }]
      : offered;
  return models.map((model) =>
    rowOf(model, harness, {
      current,
      executor,
      switches:
        (!current && canSwitch) ||
        section?.switches?.items.includes(model) === true,
    }),
  );
};

/** Each model keeps the account for its own catalog, including in results from other tabs. */
export const modelsOf = (
  context: PickerContext,
  harnesses: readonly PickerItem[],
  offer: Parameters<typeof rowsOf>[2],
) => harnesses.flatMap((harness) => rowsOf(context, harness, offer));

export const FAVORITES_TAB = "favorites";

type ModelFilter = {
  readonly expanded: boolean;
  readonly favorites: Pick<ReadonlySet<string>, "has">;
  readonly query: string;
  readonly tab: string;
};

/** Search spans the offer. Without a query, keep the first six plus favorites and the current choice. */
export const visibleModels = (
  all: readonly ModelRow[],
  { expanded, favorites, query, tab }: ModelFilter,
) => {
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length > 0) {
    const rows = all.filter(({ harness, item }) =>
      words.every((word) =>
        `${harness.label} ${harness.value} ${item.label} ${item.value}`
          .toLowerCase()
          .includes(word),
      ),
    );
    return { hidden: 0, rows };
  }
  const starred = ({ id, listed }: ModelRow) => listed && favorites.has(id);
  if (tab === FAVORITES_TAB) return { hidden: 0, rows: all.filter(starred) };
  const rows = all.filter(({ harness }) => harness.value === tab);
  const primary = rows.filter(
    (row, index) => index < 6 || row.item.checked || starred(row),
  );
  return {
    hidden: rows.length - primary.length,
    rows: expanded ? rows : primary,
  };
};

export const optionId = (base: string, row: ModelRow) =>
  `${base}-model-${encodeURIComponent(row.id)}`;
