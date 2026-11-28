import { useEffect, useEffectEvent, useMemo } from "react";

import {
  type LocalNodeClient,
  orderExecutionWorkspaces,
  type Session,
  type SessionStartResult,
  type Workspace,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  busyText,
  type CommandRun,
  type CommandState,
  useCommand,
} from "../../../command/index.js";
import { type Fault, readOnce, useHost } from "../../../host/index.js";
import { type Loaded, useLoaded } from "../../../records/index.js";
import { SessionDetail } from "../session/index.js";

/** The largest page the Node serves for a list. */
const WORKSPACE_PAGE = 100;

/** What starts a chat: an Agent and the Workspace its Session runs in. */
export type ChatInput = {
  readonly agentId: string;
  readonly agentName: string;
  readonly workspaceId: string;
};

/** The idle Session a chat created, the ID of the command that created it, and the name of the Agent it chats with. */
export type ChatCreated = {
  readonly agentName: string;
  readonly commandId: string;
  readonly session: Session;
};

type Failure = Extract<CommandState<unknown>, { readonly status: "failed" }>;

/** Creates a Session for an Agent in a Workspace. The Session stays idle until `chatStartRun` starts it. */
export const chatCreateRun =
  (client: LocalNodeClient): CommandRun<ChatInput, ChatCreated> =>
  ({ agentId, agentName, workspaceId }, { commandId, options }) =>
    client
      .createSession(
        { agentId, commandId, expectedRevision: "0", workspaceId },
        options,
      )
      .then(({ session }) => ({ agentName, commandId, session }));

/**
 * Starts a created Session: it takes turns once it runs. The start's command
 * ID derives from the create's, so every attempt sends the same ID and the
 * Node answers the first receipt instead of starting it twice.
 */
export const chatStartRun =
  (client: LocalNodeClient): CommandRun<ChatCreated, SessionStartResult> =>
  ({ commandId, session }, { options }) =>
    client.startSession(
      {
        commandId: `${commandId}.start`,
        expectedRevision: session.revision,
        sessionId: session.id,
      },
      options,
    );

/**
 * Reads the Workspace a chat runs in: the Project's first ready Workspace, the
 * Node's own pick for a batch of Sessions, or none when the Project has no
 * ready one.
 */
export const chatWorkspaceRead = (
  client: LocalNodeClient,
  projectId: string,
): Effect.Effect<undefined | Workspace, Fault> =>
  readOnce((options) =>
    client.listWorkspaces(
      { afterCursor: "0", limit: WORKSPACE_PAGE, projectId },
      options,
    ),
  ).pipe(Effect.map(({ items }) => orderExecutionWorkspaces(items)[0]));

/** The Workspace a chat in this Project runs in, read once. */
export const useChatWorkspace = (
  projectId: string,
): Loaded<undefined | Workspace> => {
  const { client } = useHost();
  const read = useMemo(
    () => chatWorkspaceRead(client, projectId),
    [client, projectId],
  );
  return useLoaded(read);
};

/** Why a chat cannot start now, or nothing when it can or the Workspaces are still loading. */
export const chatNote = (
  workspace: Loaded<undefined | Workspace>,
): string | undefined => {
  switch (workspace.status) {
    case "denied":
      return "This session may not read the Workspaces of this Project, so Chat is off.";
    case "loading":
      return undefined;
    case "not_found":
      return "The Node holds no record of the Workspaces of this Project, so Chat is off.";
    case "offline":
      return "The Node did not answer when asked for the Workspaces of this Project, so Chat is off.";
    case "ready":
      return workspace.value === undefined
        ? "This Project has no ready Workspace to run a Session in, so Chat is off."
        : undefined;
    case "unavailable":
      return "This Node does not list Workspaces yet, so Chat is off.";
  }
};

/** Where a chat is: its two commands, create then start, read as one. */
export type ChatState =
  | {
      readonly created: ChatCreated;
      readonly failure: Failure;
      readonly stage: "start";
      readonly step: "failed";
    }
  | {
      readonly created: ChatCreated;
      readonly step: "started" | "starting";
    }
  | {
      readonly failure: Failure;
      readonly stage: "create";
      readonly step: "failed";
    }
  | { readonly step: "creating" }
  | { readonly step: "idle" };

/** The state of a chat from the states of its create and start commands. */
export const chatState = (
  create: CommandState<ChatCreated>,
  start: CommandState<unknown>,
): ChatState => {
  if (create.status === "idle") return { step: "idle" };
  if (create.status === "running") return { step: "creating" };
  if (create.status === "failed")
    return { failure: create, stage: "create", step: "failed" };
  const created = create.receipt;
  if (start.status === "failed")
    return { created, failure: start, stage: "start", step: "failed" };
  return { created, step: start.status === "done" ? "started" : "starting" };
};

/** A request is in flight: no second one starts. */
export const chatBusy = ({ step }: ChatState): boolean =>
  step === "creating" || step === "starting";

/** The chat holds a created Session: Chat again would create a second one. */
export const chatHoldsSession = (state: ChatState): boolean =>
  "created" in state;

/** What a person does about a chat. */
export type Chat = {
  /** Creates a Session for an Agent, then starts it. */
  readonly begin: (input: ChatInput) => void;
  /** Back to no chat; no effect while a request is in flight. */
  readonly reset: () => void;
  /** After a failure: sends the step that failed again, under the same command ID. */
  readonly retry: () => void;
  readonly state: ChatState;
};

/**
 * A chat as two commands: create a Session, and once it exists, start it. A
 * start that fails keeps the Session in the state, so the person starts it
 * again or opens it, and Chat never creates a second Session.
 */
export const useChat = (): Chat => {
  const { client } = useHost();
  const create = useCommand(chatCreateRun(client));
  const start = useCommand(chatStartRun(client));
  const state = chatState(create.state, start.state);
  const unstarted =
    state.step === "starting" && start.state.status === "idle"
      ? state.created
      : undefined;
  const startCreated = useEffectEvent((created: ChatCreated) => {
    start.start(created);
  });
  useEffect(() => {
    if (unstarted !== undefined) startCreated(unstarted);
  }, [unstarted]);
  return {
    begin: create.start,
    reset: () => {
      create.reset();
      start.reset();
    },
    retry: () => {
      if (create.state.status === "failed") create.retry();
      else start.retry();
    },
    state,
  };
};

const createFailureText = (failure: Failure): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      return "The Agent or its Workspace changed or is gone. Wait for the list to update, then try Chat again.";
    case "denied":
      return "This session may not create Sessions.";
    case "invalid":
      return "The Node refused to create a Session for this Agent.";
    case "offline":
      return "The Node did not answer, so the Session may already exist. Try again to find out.";
    case "unavailable":
      return "This Node does not offer Sessions yet.";
    case "unknown":
      return "The Node could not create a Session for this Agent.";
  }
};

const startFailureText = (failure: Failure): string => {
  const prefix = "The Session was created but is not running.";
  switch (failure.reason) {
    case "busy":
      return `${prefix} ${busyText(failure)}`;
    case "conflict":
      return `${prefix} It changed before it could start. Open it to see where it stands.`;
    case "denied":
      return `${prefix} This session may not start Sessions.`;
    case "invalid":
      return `${prefix} The Node refused to start it.`;
    case "offline":
      return `${prefix} The Node did not answer, so it may be running already. Start it again to find out.`;
    case "unavailable":
      return `${prefix} This Node does not start Sessions yet.`;
    case "unknown":
      return `${prefix} The Node could not start it.`;
  }
};

const statusText = (state: ChatState): string => {
  switch (state.step) {
    case "creating":
      return "Creating a Session…";
    case "failed":
      return state.stage === "create"
        ? createFailureText(state.failure)
        : startFailureText(state.failure);
    case "idle":
    case "started":
      return "";
    case "starting":
      return "Starting the Session…";
  }
};

/**
 * One polite status line for a chat in flight or failed. After an unanswered
 * step, a retry sends it again; after a failed start, the person can open the
 * Session that exists.
 */
export const ChatStatus = ({
  onOpen,
  onRetry,
  state,
}: {
  readonly onOpen: (created: ChatCreated) => void;
  readonly onRetry: () => void;
  readonly state: ChatState;
}) => (
  <>
    <p
      aria-live="polite"
      className="agent-status"
      data-status={state.step}
      role="status"
    >
      {statusText(state)}
    </p>
    {state.step === "failed" && state.failure.reason === "offline" ? (
      <button onClick={onRetry} type="button">
        {state.stage === "create" ? "Try again" : "Start again"}
      </button>
    ) : null}
    {state.step === "failed" && state.stage === "start" ? (
      <button
        onClick={() => {
          onOpen(state.created);
        }}
        type="button"
      >
        Open Session
      </button>
    ) : null}
  </>
);

/** One Session of an Agent: its transcript and composer, with a way back to the Agents. */
export const AgentSession = ({
  onBack,
  sessionId,
  title,
}: {
  readonly onBack: () => void;
  readonly sessionId: string;
  readonly title: string;
}) => (
  <section aria-labelledby="agent-session-title" className="agent-session">
    <div className="agent-session-bar">
      <button onClick={onBack} type="button">
        Back to Agents
      </button>
      <h2 id="agent-session-title">{title}</h2>
    </div>
    <SessionDetail sessionId={sessionId} />
  </section>
);
