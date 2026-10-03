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

import { type InputFieldHandle, ScrollSurface } from "../../../ui/atoms";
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

/** The statistics beside a Session list: the total and each group's. */
export function SessionStatistics({
  overview,
}: {
  readonly overview: CockpitOverview;
}) {
  return (
    <StatGrid
      items={[
        { label: "Sessions", value: overview.total },
        {
          label: GROUP_TITLES.attention,
          primary: true,
          value: totalOf(overview, "attention"),
        },
        {
          label: GROUP_TITLES.active,
          primary: true,
          value: totalOf(overview, "active"),
        },
        { label: GROUP_TITLES.settled, value: totalOf(overview, "settled") },
      ]}
    />
  );
}

/** Each group's first rows, the ones that fit, and the keys that walk them. */
const usePreview = (whole: CockpitOverview, fit: number) => {
  const overview = useMemo(() => {
    const plan = previewRowsFor(
      fit,
      whole.groups.map((group) => group.total),
    );
    return {
      ...whole,
      groups: whole.groups.map((group, position) => ({
        ...group,
        rows: group.rows.slice(0, plan[position] ?? 1),
      })),
    };
  }, [fit, whole]);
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
  const { ids, overview } = usePreview(whole, fit.rows ?? 0);
  usePageKeys({
    filterRef,
    ids,
    ...(projectId === undefined ? {} : { projectId }),
    route,
    sessionRows: true,
  });
  return (
    <ListTemplate aside={<SessionStatistics overview={whole} />}>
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
        value={query.q}
      />
      <ListMeta count={whole.total} empty="No Sessions yet." query={query.q} />
      <ScrollSurface flex={1} onLayout={fit.handleLayout}>
        <OverviewSections
          focusRequest={ui.focusRequest}
          inProject={projectId !== undefined}
          {...(state.observedAt === undefined ? {} : { now: state.observedAt })}
          onOpen={(sessionId) => {
            // Back from the Session returns to this row, selected.
            dispatch({ sessionId, type: "select" });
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
      </ScrollSurface>
    </ListTemplate>
  );
}
