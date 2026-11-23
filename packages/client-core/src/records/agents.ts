import { AGENT_AGGREGATE_TYPE, type AgentRecord } from "@maiaos/sdk";
import { Effect, Option } from "effect";

import { pageOf, type RecordsKind } from "./kind.js";
import { makeRecordsView } from "./records.js";
import type { RecordsState } from "./state.js";

/** The Project whose Agents a view holds. */
export type AgentsScope = { readonly projectId: string };

/** The state of an Agents view. */
export type AgentsState = RecordsState<AgentRecord>;

const agentsKind = ({ projectId }: AgentsScope): RecordsKind<AgentRecord> => ({
  aggregateType: AGENT_AGGREGATE_TYPE,
  id: (agent) => agent.id,
  inScope: (agent) => agent.projectId === projectId,
  list: (api, page) =>
    api
      .listAgents({ ...page, projectId })
      .pipe(Effect.map((result) => pageOf(result.items, result.nextCursor))),
  revision: (agent) => agent.revision,
  show: (api, id) =>
    api.showAgent(id).pipe(Effect.map(Option.map((result) => result.agent))),
});

/**
 * The Agents of one Project, live: `agents.list` fills the snapshot and
 * `agents.show` reads each Agent a committed change names.
 */
export const makeAgentsView = (
  scope: AgentsScope,
  emit: (state: AgentsState) => void,
) => makeRecordsView(agentsKind(scope), emit);
