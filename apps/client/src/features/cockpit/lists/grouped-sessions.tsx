import { useMemo, useRef } from "react";

import type {
  CockpitOverview,
  CockpitState,
  OverviewGroupId,
} from "@maiaos/client-core/cockpit";
import {
  type AppRoute,
  type ListQuery,
  updateListQuery,
} from "@maiaos/client-core/navigation";
import { View } from "@tamagui/core";

import type { InputFieldHandle } from "../../../ui/atoms";
import { ListTemplate, StatGrid } from "../../shell";
import { useCockpitContext, usePageKeys } from "../provider";

import { ListHeader, ListMeta, SearchField } from "./list-parts";
import { OverviewSections } from "./overview";
import { useFittedRows } from "./paging";
import { GROUP_TITLES } from "./row-text";
import { groupedRows, previewRowsFor } from "./rows";

/** Where an "All N" link leads for one group. */
export type GroupLink = (group: OverviewGroupId) => {
  readonly query?: Partial<ListQuery>;
  readonly route: AppRoute;
};

type Props = {
  readonly groupLink: GroupLink;
  readonly projectId?: string;
  readonly query: ListQuery;
  readonly route: AppRoute;
  readonly state: CockpitState;
};

const totalOf = (overview: CockpitOverview, id: OverviewGroupId) =>
  overview.groups.find((group) => group.id === id)?.total ?? 0;

function Statistics({ overview }: { readonly overview: CockpitOverview }) {
  return (
    <StatGrid
      items={[
        { label: "Sessions", value: overview.total },
        {
          label: GROUP_TITLES.attention,
          value: totalOf(overview, "attention"),
        },
        { label: "Active", value: totalOf(overview, "active") },
        { label: "Idle", value: totalOf(overview, "settled") },
      ]}
    />
  );
}

/** Each group's first rows, the ones that fit, and the keys that walk them. */
const usePreview = (whole: CockpitOverview, fit: number) => {
  const shown = whole.groups.filter((group) => group.total > 0).length;
  const preview = previewRowsFor(fit, shown);
  const overview = useMemo(
    () => ({
      ...whole,
      groups: whole.groups.map((group) => ({
        ...group,
        rows: group.rows.slice(0, preview),
      })),
    }),
    [preview, whole],
  );
  const ids = useMemo(
    () =>
      overview.groups.flatMap((group) =>
        group.rows.map((row) => row.sessionId),
      ),
    [overview],
  );
  return { ids, overview };
};

/**
 * Sessions grouped by what needs a person, what is moving and what rests:
 * each group's first rows with an "All N" link to its paged list, beside
 * the group statistics.
 */
export function GroupedSessions({
  groupLink,
  projectId,
  query,
  route,
  state,
}: Props) {
  const { dispatch, navigation, ui } = useCockpitContext();
  const filterRef = useRef<InputFieldHandle>(null);
  const fit = useFittedRows();
  const whole = useMemo(
    () => groupedRows(state, query.q, projectId),
    [projectId, query.q, state],
  );
  const { ids, overview } = usePreview(whole, fit.rows);
  usePageKeys({
    filterRef,
    ids,
    ...(projectId === undefined ? {} : { projectId }),
    route,
  });
  return (
    <ListTemplate aside={<Statistics overview={whole} />}>
      <ListHeader
        count={whole.total}
        onNew={() => {
          dispatch({ overlay: { kind: "new" }, type: "overlay" });
        }}
        title="Sessions"
      />
      <SearchField
        filterRef={filterRef}
        onSearch={(q) => {
          navigation.setList(updateListQuery(query, { q }));
        }}
        placeholder="Search Sessions…"
        value={query.q}
      />
      {whole.total === 0 ? (
        <ListMeta empty="No Sessions yet." query={query.q} />
      ) : undefined}
      <View flex={1} minHeight={0} onLayout={fit.handleLayout}>
        <OverviewSections
          focusRequest={ui.focusRequest}
          inProject={projectId !== undefined}
          onOpen={(sessionId) => {
            navigation.go({ name: "session", sessionId });
          }}
          onShowGroup={(group) => {
            const link = groupLink(group);
            navigation.go(link.route, {
              ...link.query,
              ...(query.q === "" ? {} : { q: query.q }),
            });
          }}
          overview={overview}
          {...(ui.selection.selectedId === undefined
            ? {}
            : { selectedId: ui.selection.selectedId })}
        />
      </View>
    </ListTemplate>
  );
}
