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
  query,
  route,
  state,
  title,
}: {
  readonly attentionOnly: boolean;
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
    <CockpitPage
      route={SESSIONS}
      scope={{ kind: "all" }}
      showTitle={false}
      title="Sessions"
    >
      {gate ??
        (context.state === undefined ? undefined : (
          <SessionsBody
            attentionOnly={false}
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
      showTitle={false}
      title={GROUP_TITLES.attention}
    >
      {gate ??
        (context.state === undefined ? undefined : (
          <SessionsBody
            attentionOnly
            query={query}
            route={ATTENTION}
            state={context.state}
            title={GROUP_TITLES.attention}
          />
        ))}
    </CockpitPage>
  );
}
