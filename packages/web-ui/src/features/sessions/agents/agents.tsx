import { useState } from "react";

import type { AgentsState } from "@maiaos/client-core/records";
import type { AgentRecord, Workspace } from "@maiaos/sdk";

import {
  type Loaded,
  RecordsPanel,
  useAgents,
} from "../../../records/index.js";
import { Heading, Meta, Moment, ProjectScope } from "../../../screens/index.js";

import {
  AgentSession,
  type Chat,
  chatBusy,
  chatHoldsSession,
  chatNote,
  ChatStatus,
  useChat,
  useChatWorkspace,
} from "./chat.js";
import type { PersonaTarget } from "./persona-draft/index.js";
import { PersonaEditor } from "./persona-form.js";

/** What the Agents screen shows in place of its list. */
type View =
  | { readonly kind: "editor"; readonly target: PersonaTarget }
  | { readonly kind: "list" }
  | {
      readonly kind: "session";
      readonly sessionId: string;
      readonly title: string;
    };

const LIST: View = { kind: "list" };

type AgentActions = {
  /** An action is in flight: no second one starts. */
  readonly busy: boolean;
  /** Chat starts a Session for an Agent that has no home Session. */
  readonly canChat: boolean;
  readonly onChat: (agent: AgentRecord) => void;
  readonly onEdit: (agent: AgentRecord) => void;
};

const AgentRow = ({
  agent,
  busy,
  canChat,
  onChat,
  onEdit,
}: AgentActions & { readonly agent: AgentRecord }) => {
  const { spec, state, updatedAt } = agent;
  const { harness, homeSessionId, instruction, name, placement } = spec;
  const hasHome = homeSessionId !== undefined;
  return (
    <li>
      <h2>{name}</h2>
      <Meta
        items={[
          ["State", state],
          ["Harness", harness],
          ["Placement", placement],
          ["Updated", <Moment iso={updatedAt} key="updated" />],
        ]}
      />
      <p className="excerpt">{instruction}</p>
      {state === "active" ? (
        <div className="agent-actions">
          <button
            aria-label={`Edit persona of ${name}`}
            disabled={busy}
            onClick={() => {
              onEdit(agent);
            }}
            type="button"
          >
            Edit persona
          </button>
          <button
            aria-label={
              hasHome ? `Open home Session of ${name}` : `Chat with ${name}`
            }
            disabled={busy || !(hasHome || canChat)}
            onClick={() => {
              onChat(agent);
            }}
            type="button"
          >
            {hasHome ? "Open home Session" : "Chat"}
          </button>
        </div>
      ) : null}
    </li>
  );
};

const AgentRows = ({
  records,
  ...actions
}: AgentActions & { readonly records: readonly AgentRecord[] }) =>
  records.length === 0 ? (
    <p className="empty">No Agents in this Project yet.</p>
  ) : (
    <ul className="records">
      {records.map((agent) => (
        <AgentRow agent={agent} key={agent.id} {...actions} />
      ))}
    </ul>
  );

/** The Agents of a view state, each with its actions: a list, an empty state, or why there is none. */
export const AgentListView = ({
  state,
  ...actions
}: AgentActions & { readonly state: AgentsState }) => (
  <RecordsPanel label="agents" state={state} surface="agents">
    {({ records }) => <AgentRows records={records} {...actions} />}
  </RecordsPanel>
);

/** The live Agents of a Project. Leaving and coming back reads them again, so a saved change shows. */
const AgentsPanel = ({
  onCreate,
  projectId,
  ...actions
}: AgentActions & {
  readonly onCreate: () => void;
  readonly projectId: string;
}) => {
  const state = useAgents(projectId);
  return (
    <>
      {state.capability === "available" ? (
        <div className="agent-toolbar">
          <button disabled={actions.busy} onClick={onCreate} type="button">
            New Agent
          </button>
        </div>
      ) : null}
      <AgentListView state={state} {...actions} />
    </>
  );
};

const AgentsHome = ({
  chat,
  onView,
  projectId,
  workspace,
}: {
  readonly chat: Chat;
  readonly onView: (view: View) => void;
  readonly projectId: string;
  readonly workspace: Loaded<undefined | Workspace>;
}) => {
  const workspaceId =
    workspace.status === "ready" ? workspace.value?.id : undefined;
  const note = chatNote(workspace);
  return (
    <>
      <ChatStatus
        onOpen={({ agentName, session }) => {
          chat.reset();
          onView({
            kind: "session",
            sessionId: session.id,
            title: `Chat with ${agentName}`,
          });
        }}
        onRetry={() => {
          chat.retry();
        }}
        state={chat.state}
      />
      {note === undefined ? null : (
        <p className="notice" data-state="unavailable" role="status">
          {note}
        </p>
      )}
      <AgentsPanel
        busy={chatBusy(chat.state)}
        canChat={workspaceId !== undefined && !chatHoldsSession(chat.state)}
        onChat={({ id, spec }) => {
          if (spec.homeSessionId !== undefined)
            onView({
              kind: "session",
              sessionId: spec.homeSessionId,
              title: `${spec.name}: home Session`,
            });
          else if (workspaceId !== undefined)
            chat.begin({ agentId: id, agentName: spec.name, workspaceId });
        }}
        onCreate={() => {
          onView({ kind: "editor", target: { kind: "create", projectId } });
        }}
        onEdit={(agent) => {
          onView({ kind: "editor", target: { agent, kind: "revise" } });
        }}
        projectId={projectId}
      />
    </>
  );
};

const ProjectAgents = ({ projectId }: { readonly projectId: string }) => {
  const chat = useChat();
  const workspace = useChatWorkspace(projectId);
  const [view, setView] = useState<View>(LIST);
  if (chat.state.step === "started")
    return (
      <AgentSession
        onBack={() => {
          chat.reset();
        }}
        sessionId={chat.state.created.session.id}
        title={`Chat with ${chat.state.created.agentName}`}
      />
    );
  if (view.kind === "session")
    return (
      <AgentSession
        onBack={() => {
          setView(LIST);
        }}
        sessionId={view.sessionId}
        title={view.title}
      />
    );
  if (view.kind === "editor")
    return (
      <PersonaEditor
        onClose={() => {
          setView(LIST);
        }}
        target={view.target}
      />
    );
  return (
    <AgentsHome
      chat={chat}
      onView={(next) => {
        setView(next);
      }}
      projectId={projectId}
      workspace={workspace}
    />
  );
};

/**
 * The Agents screen: pick a Project, read its Agents live, create an Agent,
 * edit the persona of one, or chat with one in a Session of its own.
 */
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
