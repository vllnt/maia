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
import {
  GROUP_TITLES,
  overviewLabel,
  overviewStatus,
  rowGlyph,
} from "./row-text";
import { useRowText } from "./row-text-hook";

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
            variant={on ? "primary" : "secondary"}
          >
            {option === "all" ? "All" : GROUP_TITLES[option]}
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
  const { dispatch, navigation, state, ui } = useCockpitContext();
  const selected = ui.selection.selectedId;
  const now = state?.observedAt;
  const register = useRowFocus({
    focusRequest: ui.focusRequest,
    ...(selected === undefined ? {} : { id: selected }),
  });
  const text = useRowText(rows, inProject, now);
  return (
    <View gap="$space2" paddingBottom="$space4" paddingHorizontal="$space3">
      {rows.map((row) => (
        <ListRow
          detail={text.detail(row)}
          focusRef={register(row.sessionId)}
          glyph={rowGlyph(row)}
          key={row.sessionId}
          label={overviewLabel(row, row.sessionId === selected)}
          onPress={() => {
            // Back from the Session returns to this row, selected.
            dispatch({ sessionId: row.sessionId, type: "select" });
            navigation.go({ name: "session", sessionId: row.sessionId });
          }}
          selected={row.sessionId === selected}
          status={overviewStatus(row)}
          title={text.title(row)}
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
  /** Whether the list shows its title; not where the page title says it. */
  readonly showTitle?: boolean;
  readonly title: string;
};

/**
 * A paged Session list: title, search, an optional state filter, the rows
 * that fit and the pagination. Search, filter and page live in the URL.
 */
export function PagedSessions(props: Props) {
  const { filterable, projectId, query, route, rows, title } = props;
  const showTitle = props.showTitle ?? true;
  const { dispatch, navigation } = useCockpitContext();
  const filterRef = useRef<InputFieldHandle>(null);
  const fit = useFittedRows(1);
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
    sessionRows: true,
  });
  return (
    <>
      {showTitle ? (
        <ListHeader
          count={rows.length}
          onNew={() => {
            dispatch({ overlay: { kind: "new" }, type: "overlay" });
          }}
          title={title}
        />
      ) : undefined}
      <SearchField
        filterRef={filterRef}
        onSearch={(q) => {
          navigation.setList(updateListQuery(query, { q }));
        }}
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
      <ListMeta count={rows.length} query={query.q} />
      <View flex={1} minHeight={0} onLayout={fit.handleLayout}>
        <SessionRows inProject={projectId !== undefined} rows={page.visible} />
        <CollectionPagination
          label={`${title} pages`}
          {...(page.nextPage === undefined ? {} : { onNext: page.nextPage })}
          {...(page.previousPage === undefined
            ? {}
            : { onPrevious: page.previousPage })}
          page={page.pageText}
          range={page.rangeText}
        />
      </View>
    </>
  );
}
