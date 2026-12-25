import { useMemo, useState } from "react";

import { type LocalNodeClient, MAX_AGENT_PAGE_SIZE } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  type PreviewConfirmRun,
  usePreviewConfirm,
} from "../../../command/index.js";
import { type HostRequest, readOnce, useHost } from "../../../host/index.js";
import { useLoaded } from "../../../records/index.js";
import { Heading, ProjectScope } from "../../../screens/index.js";
import {
  confirmCreate,
  type Created,
  type CreatePreview,
  emptyForm,
  type FieldErrors,
  previewCreate,
  type RoutineDraft,
  validateDraft,
  withListedAgent,
} from "../operations/index.js";

import {
  type AgentChoices,
  NO_CHOICES,
  type ProjectAgents,
} from "./agent-choices.js";
import { CreateRoutineView } from "./view.js";

const NO_ERRORS: FieldErrors = {};

/** The two requests of a create or an import: the preview of a draft, then the confirmation that sends back what the preview bound. */
export const routineCreateRun = (
  request: HostRequest,
): PreviewConfirmRun<RoutineDraft, CreatePreview, Created> => ({
  confirm: (draft, preview, call) =>
    confirmCreate(request, { draft, preview }, call),
  preview: (draft, call) => previewCreate(request, draft, call),
});

/**
 * One read of the first page of this Project's active Agents, by name: the Node
 * refuses a Routine of a disabled Agent. A failed read
 * is a value and not a failure, so the choices always name the Project they list.
 */
export const agentChoicesOf = (
  client: LocalNodeClient,
  projectId: string,
): Effect.Effect<ProjectAgents> =>
  readOnce((options) =>
    client.listAgents({ limit: MAX_AGENT_PAGE_SIZE, projectId }, options),
  ).pipe(
    Effect.map(({ items }): ProjectAgents => ({
      agents: items
        .filter(({ state }) => state === "active")
        .map(({ id, spec }) => ({ id, name: spec.name })),
      failed: false,
      projectId,
    })),
    Effect.catch(() =>
      Effect.succeed<ProjectAgents>({ agents: [], failed: true, projectId }),
    ),
  );

/**
 * The Agents of this Project, read when the screen opens and again for another
 * Project. Until the Node answers for this Project, and after a failed read,
 * it offers none, so the form never shows an Agent it did not list.
 */
const useAgentChoices = (projectId: string): AgentChoices => {
  const { client } = useHost();
  const read = useMemo(
    () => agentChoicesOf(client, projectId),
    [client, projectId],
  );
  const loaded = useLoaded(read);
  return loaded.status === "ready" && loaded.value.projectId === projectId
    ? loaded.value
    : NO_CHOICES;
};

const RoutineCreator = ({ projectId }: { readonly projectId: string }) => {
  const { request } = useHost();
  const create = usePreviewConfirm(routineCreateRun(request));
  const [entered, setEntered] = useState(emptyForm);
  const [attempted, setAttempted] = useState(false);
  const agents = useAgentChoices(projectId);
  const form = withListedAgent(
    entered,
    agents.agents.map(({ id }) => id),
  );
  const checked = validateDraft(form, projectId);
  return (
    <CreateRoutineView
      agents={agents}
      errors={attempted && !checked.ok ? checked.errors : NO_ERRORS}
      form={form}
      onAnother={() => {
        create.reset();
        setEntered(emptyForm());
        setAttempted(false);
      }}
      onBack={() => {
        create.reset();
      }}
      onChange={(change) => {
        setEntered((current) => ({ ...current, ...change }));
      }}
      onConfirm={() => {
        create.confirm();
      }}
      onPreview={() => {
        setAttempted(true);
        if (checked.ok) create.start(checked.draft);
      }}
      onRetry={() => {
        create.retry();
      }}
      state={create.state}
    />
  );
};

/**
 * The New routine screen: a form for a cron or an event Routine in a Project,
 * owned by one of its Agents, with a target, or run by an executor; the Node's
 * preview of it; and the confirmation that creates it. The preview appears as
 * the Node returned it, and the confirmation sends back its digest and proof
 * under the command ID of the preview.
 */
export const CreateRoutineScreen = () => (
  <>
    <Heading
      summary="Preview a Routine on this Node, then create it."
      title="New routine"
    />
    <ProjectScope noun="Routines">
      {(projectId) => <RoutineCreator projectId={projectId} />}
    </ProjectScope>
  </>
);
