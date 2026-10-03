import { useMemo } from "react";

import type { CockpitState } from "@maiaos/client-core/cockpit";
import type { AppRoute, ListQuery } from "@maiaos/client-core/navigation";
import { useLocalSearchParams } from "expo-router";

import { InlineState } from "../../../ui/molecules";
import { ListTemplate } from "../../shell";
import { CockpitPage } from "../frame";
import {
  filteredRows,
  gateFor,
  GROUP_TITLES,
  groupedRows,
  GroupedSessions,
  PagedSessions,
  SessionStatistics,
  useListQuery,
} from "../lists";
import { useCockpitContext } from "../provider";

function ProjectBody({
  projectId,
  query,
  route,
  state,
}: {
  readonly projectId: string;
  readonly query: ListQuery;
  readonly route: AppRoute;
  readonly state: CockpitState;
}) {
  const { q, state: filter } = query;
  const rows = useMemo(
    () =>
      filter === undefined
        ? []
        : filteredRows(state, { q, state: filter }, projectId),
    [filter, projectId, q, state],
  );
  if (!state.index.projects.has(projectId))
    return <InlineState text="This Project isn’t on this Node." />;
  if (filter === undefined)
    return (
      <GroupedSessions
        groupLink={(group) => ({ query: { state: group }, route })}
        projectId={projectId}
        query={query}
        route={route}
        state={state}
      />
    );
  return (
    <ListTemplate
      aside={<SessionStatistics overview={groupedRows(state, q, projectId)} />}
    >
      <PagedSessions
        filterable
        projectId={projectId}
        query={query}
        route={route}
        rows={rows}
        title={GROUP_TITLES[filter]}
      />
    </ListTemplate>
  );
}

/**
 * `/p/[projectId]`: the Project's Sessions grouped by attention; with a
 * `state` filter, that group paged under the filter tabs, where All
 * returns to the groups.
 */
export function ProjectPage() {
  const context = useCockpitContext();
  const { projectId: raw } = useLocalSearchParams<{ projectId: string }>();
  const projectId = typeof raw === "string" ? raw : "";
  const query = useListQuery();
  const route = useMemo<AppRoute>(
    () => ({ name: "project", projectId }),
    [projectId],
  );
  const { state } = context;
  return (
    <CockpitPage
      route={route}
      title={state?.index.projects.get(projectId)?.name ?? "Project"}
    >
      {gateFor(context) ??
        (state === undefined ? undefined : (
          <ProjectBody
            projectId={projectId}
            query={query}
            route={route}
            state={state}
          />
        ))}
    </CockpitPage>
  );
}
