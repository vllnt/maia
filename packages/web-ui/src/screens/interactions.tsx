import type { InteractionsState } from "@maiaos/client-core/records";
import type { Interaction } from "@maiaos/sdk";

import {
  type AvailableRecords,
  RecordsPanel,
  useInteractions,
} from "../records/index.js";

import { Heading, Meta, Moment } from "./display.js";
import { ProjectScope, SessionScope } from "./scope.js";

const InteractionRow = ({
  interaction,
}: {
  readonly interaction: Interaction;
}) => (
  <li>
    <h2>{interaction.subject}</h2>
    <Meta
      items={[
        ["Status", interaction.lifecycleStatus],
        ["Kind", interaction.kind],
        ["Opened", <Moment iso={interaction.createdAt} key="opened" />],
      ]}
    />
    <p className="excerpt">{interaction.body}</p>
  </li>
);

const InteractionRows = ({ records }: AvailableRecords<Interaction>) =>
  records.length === 0 ? (
    <p className="empty">No Interactions in this Session yet.</p>
  ) : (
    <ul className="records">
      {records.map((interaction) => (
        <InteractionRow
          interaction={interaction}
          key={interaction.interactionId}
        />
      ))}
    </ul>
  );

/** The Interactions of a view state: a list, an empty state, or why there is none. */
export const InteractionList = ({
  state,
}: {
  readonly state: InteractionsState;
}) => (
  <RecordsPanel label="interactions" state={state} surface="interactions">
    {InteractionRows}
  </RecordsPanel>
);

const SessionInteractions = ({
  projectId,
  sessionId,
}: {
  readonly projectId: string;
  readonly sessionId: string;
}) => <InteractionList state={useInteractions(projectId, sessionId)} />;

/** The Interactions screen: pick a Project and a Session, read its Interactions live. */
export const InteractionsScreen = () => (
  <>
    <Heading
      summary="The questions and approvals of a Session, as the Node holds them."
      title="Interactions"
    />
    <ProjectScope noun="Interactions">
      {(projectId) => (
        <SessionScope key={projectId} projectId={projectId}>
          {(sessionId) => (
            <SessionInteractions
              key={sessionId}
              projectId={projectId}
              sessionId={sessionId}
            />
          )}
        </SessionScope>
      )}
    </ProjectScope>
  </>
);
