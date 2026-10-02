import { useMemo, useRef } from "react";

import type { OverviewRow } from "@maiaos/client-core/cockpit";
import {
  type AppRoute,
  LIST_FILTERS,
  type ListFilter,
  type ListQuery,
  updateListQuery,
} from "@maiaos/client-core/navigation";
import { View } from "@tamagui/core";

import {
  Button,
  type InputFieldHandle,
  semanticLabelProps,
} from "../../../ui/atoms";
import { CollectionPagination, ListRow } from "../../../ui/molecules";
import { useCockpitContext, usePageKeys } from "../provider";

import { ListHeader, ListMeta, SearchField } from "./list-parts";
import { useFittedRows, usePaged } from "./paging";
import { useRowFocus } from "./row-focus";
import { GROUP_TITLES, overviewLabel, overviewStatus } from "./row-text";
import { rowTitle } from "./row-title";

const FILTER_LABELS: Readonly<Record<ListFilter, string>> = {
  active: "Active",
  attention: GROUP_TITLES.attention,
  settled: "Idle",
};

const FILTER_OPTIONS: readonly ("all" | ListFilter)[] = [
  "all",
  ...LIST_FILTERS,
];

function FilterChips({
  onFilter,
  value,
}: {
  readonly onFilter: (state: "all" | ListFilter) => void;
  readonly value?: ListFilter;
}) {
  return (
    <View
      flexDirection="row"
      flexWrap="wrap"
      gap="$space2"
      role="group"
      {...semanticLabelProps("Filter by state")}
    >
      {FILTER_OPTIONS.map((option) => {
        const on = (value ?? "all") === option;
        return (
          <Button
            key={option}
            onPress={() => {
              onFilter(option);
            }}
            pressed={on}
            size="compact"
            variant={on ? "secondary" : "ghost"}
          >
            {option === "all" ? "All" : FILTER_LABELS[option]}
          </Button>
        );
      })}
    </View>
  );
}

/** The rows of one page, each opening its Session. */
function SessionRows({
  inProject,
  rows,
}: {
  readonly inProject: boolean;
  readonly rows: readonly OverviewRow[];
}) {
  const { navigation, ui } = useCockpitContext();
  const selected = ui.selection.selectedId;
  const register = useRowFocus({
    focusRequest: ui.focusRequest,
    ...(selected === undefined ? {} : { id: selected }),
  });
  return (
    <View gap="$space2" padding="$space1">
      {rows.map((row) => (
        <ListRow
          detail={row.sessionId}
          focusRef={register(row.sessionId)}
          key={row.sessionId}
          label={overviewLabel(row, row.sessionId === selected)}
          onPress={() => {
            navigation.go({ name: "session", sessionId: row.sessionId });
          }}
          selected={row.sessionId === selected}
          status={overviewStatus(row)}
          title={rowTitle(row, inProject)}
        />
      ))}
    </View>
  );
}

type Props = {
  /** Whether the state filter shows; fixed lists such as attention omit it. */
  readonly filterable: boolean;
  /** The Project the list belongs to; rows then name their executor. */
  readonly projectId?: string;
  readonly query: ListQuery;
  readonly route: AppRoute;
  /** Every row the filter and search admit, in display order. */
  readonly rows: readonly OverviewRow[];
  readonly title: string;
};

/**
 * A paged Session list: title, search, an optional state filter, the rows
 * that fit and the pagination. Search, filter and page live in the URL.
 */
export function PagedSessions(props: Props) {
  const { filterable, projectId, query, route, rows, title } = props;
  const { dispatch, navigation } = useCockpitContext();
  const filterRef = useRef<InputFieldHandle>(null);
  const fit = useFittedRows();
  const page = usePaged(rows, query, fit.rows);
  const ids = useMemo(
    () => page.visible.map((row) => row.sessionId),
    [page.visible],
  );
  usePageKeys({
    filterRef,
    ids,
    ...(page.nextPage === undefined ? {} : { nextPage: page.nextPage }),
    ...(page.previousPage === undefined
      ? {}
      : { previousPage: page.previousPage }),
    ...(projectId === undefined ? {} : { projectId }),
    route,
  });
  return (
    <>
      <ListHeader
        count={rows.length}
        onNew={() => {
          dispatch({ overlay: { kind: "new" }, type: "overlay" });
        }}
        title={title}
      />
      <SearchField
        filterRef={filterRef}
        onSearch={(q) => {
          navigation.setList(updateListQuery(query, { q }));
        }}
        placeholder="Search Sessions…"
        value={query.q}
      />
      {filterable ? (
        <FilterChips
          onFilter={(state) => {
            navigation.setList(updateListQuery(query, { state }));
          }}
          {...(query.state === undefined ? {} : { value: query.state })}
        />
      ) : undefined}
      {rows.length === 0 ? <ListMeta query={query.q} /> : undefined}
      <View flex={1} minHeight={0} onLayout={fit.handleLayout}>
        <SessionRows inProject={projectId !== undefined} rows={page.visible} />
      </View>
      <CollectionPagination
        label={`${title} pages`}
        {...(page.nextPage === undefined ? {} : { onNext: page.nextPage })}
        {...(page.previousPage === undefined
          ? {}
          : { onPrevious: page.previousPage })}
        page={page.pageText}
        range={page.rangeText}
      />
    </>
  );
}
