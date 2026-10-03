import { useMemo } from "react";

import type { CockpitState } from "@maiaos/client-core/cockpit";
import type { AppRoute, ListQuery } from "@maiaos/client-core/navigation";

import { ListTemplate } from "../../shell";
import { CockpitPage } from "../frame";
import {
  filteredRows,
  gateFor,
  GROUP_TITLES,
  groupedRows,
  PagedSessions,
  SessionStatistics,
  useListQuery,
} from "../lists";
import { useCockpitContext } from "../provider";

function SessionsBody({
  attentionOnly,
  pageTitle,
  query,
  route,
  state,
  title,
}: {
  readonly attentionOnly: boolean;
  readonly pageTitle: string;
  readonly query: ListQuery;
  readonly route: AppRoute;
  readonly state: CockpitState;
  readonly title: string;
}) {
  const filter = attentionOnly ? "attention" : query.state;
  const { q } = query;
  const rows = useMemo(
    () =>
      filteredRows(state, {
        q,
        ...(filter === undefined ? {} : { state: filter }),
      }),
    [filter, q, state],
  );
  const overview = useMemo(() => groupedRows(state, q), [q, state]);
  return (
    <ListTemplate aside={<SessionStatistics overview={overview} />}>
      <PagedSessions
        filterable={!attentionOnly}
        query={query}
        route={route}
        rows={rows}
        showTitle={title !== pageTitle}
        title={title}
      />
    </ListTemplate>
  );
}

const SESSIONS: AppRoute = { name: "sessions" };
const ATTENTION: AppRoute = { name: "attention" };

/** `/sessions`: every Session, searchable, filterable and paged. */
export function SessionsPage() {
  const context = useCockpitContext();
  const query = useListQuery();
  const gate = gateFor(context);
  const title =
    query.state === undefined ? "Sessions" : GROUP_TITLES[query.state];
  return (
    <CockpitPage route={SESSIONS} scope={{ kind: "all" }} title="Sessions">
      {gate ??
        (context.state === undefined ? undefined : (
          <SessionsBody
            attentionOnly={false}
            pageTitle="Sessions"
            query={query}
            route={SESSIONS}
            state={context.state}
            title={title}
          />
        ))}
    </CockpitPage>
  );
}

/** `/attention`: the Sessions that need a person, most urgent first. */
export function AttentionPage() {
  const context = useCockpitContext();
  const query = useListQuery();
  const gate = gateFor(context);
  return (
    <CockpitPage
      route={ATTENTION}
      scope={{ kind: "all" }}
      title={GROUP_TITLES.attention}
    >
      {gate ??
        (context.state === undefined ? undefined : (
          <SessionsBody
            attentionOnly
            pageTitle={GROUP_TITLES.attention}
            query={query}
            route={ATTENTION}
            state={context.state}
            title={GROUP_TITLES.attention}
          />
        ))}
    </CockpitPage>
  );
}
