import {
  HOME_GROUP_IDS,
  type HomeGroupId,
  homeGroupOf,
  type HomeRow,
} from "./list";

/**
 * Home's filters, kept in the address so a reload, a shared link and Back
 * show the same list: `?project=a,b&status=failed,needs-you&mine=1`.
 */
export type HomeFilters = {
  /** Keep the Sessions no Agent started: the person's own (or their manager's). */
  readonly mine: boolean;
  /** Project ids to keep; `NO_PROJECT_KEY` keeps the Sessions in no Project; empty keeps every Project. */
  readonly projects: readonly string[];
  /** Groups to keep; empty keeps every group. */
  readonly statuses: readonly HomeGroupId[];
};

export const NO_FILTERS: HomeFilters = {
  mine: false,
  projects: [],
  statuses: [],
};

/** The address's names for each filter. */
export const FILTER_PARAMETERS = {
  mine: "mine",
  project: "project",
  status: "status",
} as const;

/** The project filter's key for the Sessions in no Project. */
export const NO_PROJECT_KEY = "none";

/** Reads one search parameter; `URLSearchParams` and the router's reader both fit. */
export type ReadParameter = (name: string) => null | string | undefined;

const listOf = (value: null | string | undefined): readonly string[] => [
  ...new Set(
    (value ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== ""),
  ),
];

const isGroupId = (value: string): value is HomeGroupId =>
  HOME_GROUP_IDS.has(value);

/** The filters an address names; the reader skips an unknown status. */
export const filtersOf = (read: ReadParameter): HomeFilters => ({
  mine: read(FILTER_PARAMETERS.mine) === "1",
  projects: listOf(read(FILTER_PARAMETERS.project)),
  statuses: listOf(read(FILTER_PARAMETERS.status)).filter(isGroupId),
});

/**
 * The query for `filters`, keeping the address's other parameters: `?…`,
 * or empty when no parameter stays. An empty filter leaves the address.
 */
export const queryOf = (filters: HomeFilters, current = ""): string => {
  const query = new URLSearchParams(current);
  const put = (name: string, values: readonly string[]) => {
    if (values.length === 0) query.delete(name);
    else query.set(name, values.join(","));
  };
  put(FILTER_PARAMETERS.project, filters.projects);
  put(FILTER_PARAMETERS.status, filters.statuses);
  put(FILTER_PARAMETERS.mine, filters.mine ? ["1"] : []);
  const text = query.toString().replaceAll("%2C", ",");
  return text === "" ? "" : `?${text}`;
};

/** Whether any filter hides rows. */
export const isFiltered = (filters: HomeFilters): boolean =>
  filters.mine || filters.projects.length > 0 || filters.statuses.length > 0;

/** Adds `value` to a list, or takes it out when the list holds it. */
export const toggled = <TValue>(
  values: readonly TValue[],
  value: TValue,
): readonly TValue[] =>
  values.includes(value)
    ? values.filter((kept) => kept !== value)
    : [...values, value];

const projectKeyOf = ({ projectId }: HomeRow) => projectId ?? NO_PROJECT_KEY;

/** The rows the filters keep. */
export const applyFilters = (
  rows: readonly HomeRow[],
  { mine, projects, statuses }: HomeFilters,
): readonly HomeRow[] =>
  rows.filter(
    (row) =>
      (projects.length === 0 || projects.includes(projectKeyOf(row))) &&
      (statuses.length === 0 ||
        statuses.includes(homeGroupOf(row.session.status))) &&
      (!mine || row.session.agent === undefined),
  );

/** The one Project the filters keep, where a New Session starts; none for zero, two or more, or No Project. */
export const onlyProjectOf = (filters: HomeFilters): string | undefined => {
  const [only, ...rest] = filters.projects;
  return only === undefined || rest.length > 0 || only === NO_PROJECT_KEY
    ? undefined
    : only;
};
