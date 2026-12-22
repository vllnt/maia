import { useMemo, useState } from "react";

import type { RoutineRecord, RoutinesState } from "@maiaos/client-core/records";
import {
  type LocalNodeClient,
  MAX_AGENT_PAGE_SIZE,
  type Routine,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type CommandHandle,
  type CommandState,
  useCommand,
} from "../../../command/index.js";
import { readOnce, useHost } from "../../../host/index.js";
import {
  type AvailableRecords,
  RecordsPanel,
  useLoaded,
  useRoutines,
} from "../../../records/index.js";
import { Heading } from "../../../screens/index.js";
import {
  type AgentNames,
  NO_NAMES,
  RoutineRowView,
  type TransitionAction,
  type TransitionReceipt,
} from "../operations/index.js";

/** One pause or resume: the Routine and the revision the person saw. */
export type Transition = {
  readonly action: TransitionAction;
  readonly expectedRevision: string;
  readonly routineId: string;
};

/** Whether the Routine of a receipt is a later revision than the listed one; revisions are decimal strings. */
export const isNewer = (confirmed: Routine, listed: Routine): boolean =>
  BigInt(confirmed.revision) > BigInt(listed.revision);

/**
 * Pauses or resumes one Routine: `start` sends the request with the revision
 * the person saw, so the Node refuses it as a conflict if the Routine changed.
 */
export const useTransition = (): CommandHandle<
  Transition,
  TransitionReceipt
> => {
  const { client } = useHost();
  return useCommand<Transition, TransitionReceipt>(
    ({ action, expectedRevision, routineId }, { commandId, options }) => {
      const parameters = { commandId, expectedRevision, routineId };
      return action === "pause"
        ? client.pauseRoutine(parameters, options)
        : client.resumeRoutine(parameters, options);
    },
  );
};

/**
 * The Routine a row shows: the listed one, or the one a confirmed pause or
 * resume returned while that is a later revision. The list reads the Node
 * again on a timer, so newer server state always wins and an older receipt
 * never replaces it. The row holds the last receipt while the next command runs.
 */
export const useNewestRoutine = (
  listed: Routine,
  state: CommandState<TransitionReceipt>,
): Routine => {
  const [confirmed, setConfirmed] = useState<Routine | undefined>();
  if (state.status === "done" && state.receipt.routine !== confirmed)
    setConfirmed(state.receipt.routine);
  return confirmed !== undefined && isNewer(confirmed, listed)
    ? confirmed
    : listed;
};

/** The Agents that own the listed Routines and their Projects, each once and in order. */
export type AgentOwners = {
  readonly agentIds: readonly string[];
  readonly projectIds: readonly string[];
};

const sortedOnce = (values: readonly string[]): readonly string[] =>
  [...new Set(values)].toSorted();

/** The Agents the listed Routines name, and the Projects whose Agents the list reads for their names. */
export const agentOwners = (records: readonly RoutineRecord[]): AgentOwners => {
  const owned = records.flatMap(({ routine: { template } }) =>
    template.agentId === undefined
      ? []
      : [{ agentId: template.agentId, projectId: template.projectId }],
  );
  return {
    agentIds: sortedOnce(owned.map(({ agentId }) => agentId)),
    projectIds: sortedOnce(owned.map(({ projectId }) => projectId)),
  };
};

/**
 * The names of these Agents, by identifier: one read of the first page of
 * each Project's Agents. A Project whose read fails adds no names, so its rows
 * show identifiers.
 */
export const agentNamesOf = (
  client: LocalNodeClient,
  { agentIds, projectIds }: AgentOwners,
): Effect.Effect<AgentNames> =>
  Effect.all(
    projectIds.map((projectId) =>
      readOnce((options) =>
        client.listAgents({ limit: MAX_AGENT_PAGE_SIZE, projectId }, options),
      ).pipe(
        Effect.map(({ items }) =>
          items
            .filter(({ id }) => agentIds.includes(id))
            .map((agent): readonly [string, string] => [
              agent.id,
              agent.spec.name,
            ]),
        ),
        Effect.catch(() => Effect.succeed([])),
      ),
    ),
  ).pipe(Effect.map((pages) => new Map(pages.flat())));

const wordsOf = (key: string): readonly string[] =>
  key === "" ? [] : key.split(" ");

/**
 * The names of the Agents the listed Routines name. The Node answers one read
 * per Project and answers again when the list names another Agent, so an Agent
 * created while the screen is open shows its name; a renamed Agent shows its
 * new name when the screen opens again. Until the first answer, and after a
 * failed read, a row shows the identifier.
 */
export const useAgentNames = (
  records: readonly RoutineRecord[],
): AgentNames => {
  const { client } = useHost();
  const owners = agentOwners(records);
  const agents = owners.agentIds.join(" ");
  const projects = owners.projectIds.join(" ");
  const read = useMemo(
    () =>
      agentNamesOf(client, {
        agentIds: wordsOf(agents),
        projectIds: wordsOf(projects),
      }),
    [agents, client, projects],
  );
  const names = useLoaded(read);
  return names.status === "ready" ? names.value : NO_NAMES;
};

const RoutineRow = ({
  agentNames,
  record,
}: {
  readonly agentNames: AgentNames;
  readonly record: RoutineRecord;
}) => {
  const { start, state } = useTransition();
  const routine = useNewestRoutine(record.routine, state);
  return (
    <RoutineRowView
      agentNames={agentNames}
      fires={record.fires}
      onChange={(action) => {
        start({
          action,
          expectedRevision: routine.revision,
          routineId: routine.id,
        });
      }}
      routine={routine}
      state={state}
    />
  );
};

const RoutineList = ({
  records,
}: {
  readonly records: readonly RoutineRecord[];
}) => {
  const agentNames = useAgentNames(records);
  return (
    <ul className="records">
      {records.map((record) => (
        <RoutineRow
          agentNames={agentNames}
          key={record.routine.id}
          record={record}
        />
      ))}
    </ul>
  );
};

const RoutineRows = ({ records }: AvailableRecords<RoutineRecord>) =>
  records.length === 0 ? (
    <p className="empty">No Routines on this Node yet.</p>
  ) : (
    <RoutineList records={records} />
  );

/** The Routines of a view state, each with its latest runs and a pause or resume button: a list, an empty state, or why there is none. */
export const RoutineListView = ({
  state,
}: {
  readonly state: RoutinesState;
}) => (
  <RecordsPanel label="routines" state={state} surface="routines">
    {RoutineRows}
  </RecordsPanel>
);

/** The Routines screen: every Routine of the Node, live, with its latest runs, and a way to pause or resume each. */
export const RoutinesListScreen = () => {
  const state = useRoutines();
  return (
    <>
      <Heading
        summary="The Routines of this Node, when each runs next and its latest runs."
        title="Routines"
      />
      <RoutineListView state={state} />
    </>
  );
};
