import type { AgentsState } from "@maiaos/client-core/records";
import type { AgentRecord } from "@maiaos/sdk";

import {
  type AvailableRecords,
  RecordsPanel,
  useAgents,
} from "../records/index.js";

import { Heading, Meta, Moment } from "./display.js";
import { ProjectScope } from "./scope.js";

const AgentRow = ({ agent }: { readonly agent: AgentRecord }) => (
  <li>
    <h2>{agent.spec.name}</h2>
    <Meta
      items={[
        ["State", agent.state],
        ["Harness", agent.spec.harness],
        ["Placement", agent.spec.placement],
        ["Updated", <Moment iso={agent.updatedAt} key="updated" />],
      ]}
    />
    <p className="excerpt">{agent.spec.instruction}</p>
  </li>
);

const AgentRows = ({ records }: AvailableRecords<AgentRecord>) =>
  records.length === 0 ? (
    <p className="empty">No Agents in this Project yet.</p>
  ) : (
    <ul className="records">
      {records.map((agent) => (
        <AgentRow agent={agent} key={agent.id} />
      ))}
    </ul>
  );

/** The Agents of a view state: a list, an empty state, or why there is none. */
export const AgentList = ({ state }: { readonly state: AgentsState }) => (
  <RecordsPanel label="agents" state={state} surface="agents">
    {AgentRows}
  </RecordsPanel>
);

const ProjectAgents = ({ projectId }: { readonly projectId: string }) => (
  <AgentList state={useAgents(projectId)} />
);

/** The Agents screen: pick a Project, read its Agents live. */
export const AgentsScreen = () => (
  <>
    <Heading
      summary="The Agents of a Project, as the Node holds them."
      title="Agents"
    />
    <ProjectScope noun="Agents">
      {(projectId) => <ProjectAgents key={projectId} projectId={projectId} />}
    </ProjectScope>
  </>
);
