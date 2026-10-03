import type {
  OverviewGroupId,
  PortfolioIndex,
} from "@maiaos/client-core/cockpit";
import type { AppRoute } from "@maiaos/client-core/navigation";

import { CockpitPage } from "../frame";
import { gateFor, GroupedSessions, useListQuery } from "../lists";
import { useCockpitContext } from "../provider";

import { StartBody } from "./start-page";

const HOME: AppRoute = { name: "home" };

/** A Node with no Workspace and no Session has nothing to show yet. */
const isEmptyNode = (index: PortfolioIndex) =>
  index.workspaces.size === 0 && index.sessions.size === 0;

/** Home's "All N" links: attention to its page, the others filtered. */
const homeGroupLink = (group: OverviewGroupId) =>
  group === "attention"
    ? { route: { name: "attention" } as const }
    : { query: { state: group }, route: { name: "sessions" } as const };

/** `/`: every Session grouped by attention, or Get started on an empty Node. */
export function HomePage() {
  const context = useCockpitContext();
  const query = useListQuery();
  const { state } = context;
  const empty = state !== undefined && isEmptyNode(state.index);
  const body =
    state === undefined ? undefined : empty ? (
      <StartBody route={HOME} />
    ) : (
      <GroupedSessions
        groupLink={homeGroupLink}
        query={query}
        route={HOME}
        state={state}
      />
    );
  return (
    <CockpitPage
      route={HOME}
      scope={{ kind: "all" }}
      title={empty ? "Get started" : "Home"}
    >
      {gateFor(context) ?? body}
    </CockpitPage>
  );
}
