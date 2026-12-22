import type {
  AgentRow,
  ConversationMessage,
  ExecutorKind,
  Machine,
  Picker,
  PreviewData,
  Project,
  QueuedMessage,
  SessionRow,
  TranscriptRead,
  TurnState,
} from "../..";
import { waitsOnYou } from "../..";
import type { ConversationRef } from "../../frame";
import type { HeaderMark } from "../marks";

export type { ConversationRef } from "../../frame";

/** A Session that waits on the person, listed under an empty chat. */
export type WaitingSession = {
  /** The Node's own words for a failure, for the line's tooltip; absent when it gave none. */
  readonly detail?: string;
  readonly executor: ExecutorKind;
  readonly id: string;
  readonly line: string;
  readonly title: string;
  /** Red once the Session broke, yellow while it waits on the person. */
  readonly tone: "failed" | "needs-you";
};

/** Everything the conversation view shows about one conversation, read from the view model. */
export type ConversationSubject = {
  readonly emptyHeading: string;
  /** The line under the empty state's heading. */
  readonly emptyLine: string;
  /** Names the conversation; a view keyed by it starts fresh for each one. */
  readonly key: string;
  readonly kind: ConversationRef["kind"];
  /** What the page knows of a Session before its transcript arrives, such as its latest answer; absent knows nothing. */
  readonly lastKnown?: string;
  /** The machine a started Session runs on; absent for a new chat, which picks one, and when the data names none. */
  readonly machine?: Machine;
  readonly mark: HeaderMark;
  readonly messages: readonly ConversationMessage[];
  readonly picker: Picker;
  /** The Project the conversation belongs to, when it has one: its items rank first in a mention and its presence shows. */
  readonly projectId?: string;
  /** The messages waiting behind the running turn, in dispatch order. */
  readonly queue: readonly QueuedMessage[];
  /** How the last read of the transcript went, when it did not go well; absent after a good read. */
  readonly read?: TranscriptRead;
  /** Ids of the child Sessions in `messages` that run now; their rows show it. */
  readonly running: readonly string[];
  /** An Agent's scope: `Workspace` or `Project: <name>`. */
  readonly scope?: string;
  /** For a Session: the secrets it asked for that no one set yet, by name (open `secret_request` items of `inbox.list`). */
  readonly secretNames?: readonly string[];
  /** First messages an empty chat offers as chips. */
  readonly suggestions: readonly string[];
  /** Who a message goes to when the centre shows a child Session, or the Session a new chat's first message starts. */
  readonly target?: string;
  /** The Project a new chat goes to, so a menu can check it. */
  readonly targetId?: string;
  readonly title: string;
  readonly turn: TurnState;
  readonly usageLimit?: NonNullable<SessionRow["usageLimit"]>;
  /** Up to three Sessions that wait on the person, shown under an empty Project chat. */
  readonly waiting: readonly WaitingSession[];
};

const NO_MESSAGES: readonly ConversationMessage[] = [];
const NO_IDS: readonly string[] = [];
const NO_SUGGESTIONS: readonly string[] = [];
const NO_WAITING: readonly WaitingSession[] = [];
const IDLE: TurnState = { kind: "idle" };
const WAITING_SHOWN = 3;

const projectMark = (project: Project): HeaderMark => ({
  initial: project.avatar.initial,
  kind: "initial",
});

const agentMark = (agent: AgentRow): HeaderMark => ({
  initial: agent.avatar?.initial ?? agent.name.slice(0, 1).toUpperCase(),
  kind: "initial",
});

/** The listed Session of an id: a Project's or an Agent's; none when the data lists no such Session. */
export const sessionIn = (
  data: PreviewData,
  sessionId: string,
): SessionRow | undefined =>
  [
    ...data.projects.flatMap((project) => project.sessions),
    ...Object.values(data.agentSessions ?? {}).flat(),
  ].find((session) => session.id === sessionId);

/**
 * The Session whose executor commands a chat reads (`session.command.list`):
 * the one it shows when the data names its executor; none for a Session
 * without one, which lists no command, so the page never asks for its list.
 */
export const commandSessionOf = (
  data: PreviewData,
  sessionId?: string,
): string | undefined =>
  sessionId !== undefined &&
  sessionIn(data, sessionId)?.executorId !== undefined
    ? sessionId
    : undefined;

const agentIn = (data: PreviewData, agentId: string): AgentRow | undefined =>
  [data.assistant, ...(data.agents ?? [])].find(
    (agent) => agent?.id === agentId,
  );

const scopeOf = (data: PreviewData, agent: AgentRow): string => {
  if (agent.scope.kind === "workspace") return "Workspace";
  const { projectId } = agent.scope;
  const project = data.projects.find(({ id }) => id === projectId);
  return project === undefined ? "Project" : `Project: ${project.name}`;
};

const turnOf = (data: PreviewData, id: string): TurnState =>
  data.turns?.[id] ?? IDLE;

const NO_QUEUE: readonly QueuedMessage[] = [];

/** A conversation's turn, the queue behind it, and how its last transcript read went. */
const liveOf = (data: PreviewData, id: string) => {
  const read = data.transcriptReads?.[id];
  return {
    queue: data.queues?.[id] ?? NO_QUEUE,
    ...(read === undefined ? {} : { read }),
    turn: turnOf(data, id),
  };
};

const pickerOf = (data: PreviewData, id: string): Picker =>
  data.pickers?.[id] ?? data.picker;

const usageLimitOf = (data: PreviewData, sessionId: string | undefined) => {
  const usageLimit =
    sessionId === undefined
      ? undefined
      : sessionIn(data, sessionId)?.usageLimit;
  return usageLimit === undefined ? {} : { usageLimit };
};

/**
 * An Agent's chat picker: its home Session's once the page read it, else
 * the new-Session picker set to what the Agent runs on, so the chat and the
 * Agents list name the same executor. A model or effort the Agent leaves
 * out keeps the default when the executor is the default's, else stays empty.
 */
const agentPickerOf = (
  data: PreviewData,
  { setup }: AgentRow,
  home: string,
): Picker => {
  const own = data.pickers?.[home];
  if (own !== undefined) return own;
  if (setup === undefined) return data.picker;
  const same = setup.executor === data.picker.executor;
  return {
    ...data.picker,
    effort: setup.effort ?? (same ? data.picker.effort : ""),
    executor: setup.executor,
    model: setup.model ?? (same ? data.picker.model : ""),
  };
};

/** The Project's Sessions that wait on the person, by the one rule every count uses (`waitsOnYou`): a failure too. */
const waitingIn = (project: Project): readonly WaitingSession[] =>
  project.sessions
    .filter(waitsOnYou)
    .slice(0, WAITING_SHOWN)
    .map(({ detail, executor, id, status, statusLine, title }) => ({
      ...(detail === undefined ? {} : { detail }),
      executor,
      id,
      line: statusLine,
      title,
      tone: status === "failed" ? "failed" : "needs-you",
    }));

/** A Session is running when its row says so and its turn is not paused for limits. */
const isRunning = (data: PreviewData, sessionId: string): boolean =>
  sessionIn(data, sessionId)?.status === "running" &&
  turnOf(data, sessionId).kind !== "paused";

/** The child Sessions in `messages` that run now, so their rows can show it. */
const runningIn = (
  data: PreviewData,
  messages: readonly ConversationMessage[],
): readonly string[] =>
  messages.flatMap((message) =>
    message.kind === "child-session" && isRunning(data, message.session.id)
      ? [message.session.id]
      : [],
  );

/** What the manager is, in one line: the Project page says it, and a new Session's draft says it does not get the message. */
export const MANAGER_LINE =
  "The manager is this Project's lead Session: hand it a task and it starts and tracks Sessions for you.";

/**
 * The empty state's heading and line. A new chat's first message starts a
 * new Session of its own, so it says the manager does not receive it; the
 * manager chat says what the manager is.
 */
const emptyCopyOf = (project: Project, fresh: boolean) =>
  fresh
    ? {
        emptyHeading: `What should we work on in ${project.name}?`,
        emptyLine:
          "Your first message starts a new Session that works on it. The Project's manager does not receive it; open the Project to hand work to the manager.",
      }
    : {
        emptyHeading: project.name,
        emptyLine: MANAGER_LINE,
      };

/** The turn and the queue behind it: none yet on a new chat. */
const turnPartsOf = (data: PreviewData, projectId: string, fresh: boolean) =>
  fresh ? { queue: NO_QUEUE, turn: IDLE } : liveOf(data, projectId);

const projectSubject = (
  data: PreviewData,
  project: Project,
  kind: "new" | "project",
): ConversationSubject => {
  const fresh = kind === "new";
  const messages = fresh
    ? NO_MESSAGES
    : (data.conversations[project.id] ?? NO_MESSAGES);
  return {
    ...emptyCopyOf(project, fresh),
    key: `${kind}:${project.id}`,
    kind,
    ...(fresh || project.machine === undefined
      ? {}
      : { machine: project.machine }),
    mark: projectMark(project),
    messages,
    picker: fresh ? data.picker : pickerOf(data, project.id),
    projectId: project.id,
    running: runningIn(data, messages),
    suggestions: project.suggestions ?? NO_SUGGESTIONS,
    ...(fresh ? { target: project.name, targetId: project.id } : {}),
    title: project.name,
    ...turnPartsOf(data, project.id, fresh),
    ...usageLimitOf(data, fresh ? undefined : project.managerSessionId),
    waiting: waitingIn(project),
  };
};

/** The id of the Project that lists the Session, as a spread; none for a Session in no Project. */
const projectIdOf = (data: PreviewData, sessionId: string) => {
  const project = data.projects.find(({ sessions }) =>
    sessions.some(({ id }) => id === sessionId),
  );
  return project === undefined ? {} : { projectId: project.id };
};

/** The Session's latest answer as the page last read it, as a spread; none before the page read one. */
const lastKnownOf = ({ result }: SessionRow) =>
  result.trim() === "" ? {} : { lastKnown: `Latest answer: ${result}` };

/** The secrets a Session asked for that wait on the person, as a spread; none when it asked for none. */
const secretsAskedIn = (data: PreviewData, sessionId: string) => {
  const names = (data.inbox ?? []).flatMap((entry) =>
    entry.kind === "secret_request" &&
    entry.sessionId === sessionId &&
    entry.secretName !== undefined
      ? [entry.secretName]
      : [],
  );
  return names.length === 0 ? {} : { secretNames: names };
};

const sessionSubject = (
  data: PreviewData,
  session: SessionRow,
): ConversationSubject => ({
  emptyHeading: session.title,
  emptyLine: "This Session has no messages yet.",
  key: `session:${session.id}`,
  kind: "session",
  ...lastKnownOf(session),
  ...(session.machine === undefined ? {} : { machine: session.machine }),
  mark: {
    executor: session.executor,
    ...(session.executorId === undefined
      ? {}
      : { executorId: session.executorId }),
    kind: "executor",
  },
  messages: data.conversations[session.id] ?? NO_MESSAGES,
  picker: pickerOf(data, session.id),
  ...projectIdOf(data, session.id),
  running: NO_IDS,
  ...secretsAskedIn(data, session.id),
  suggestions: NO_SUGGESTIONS,
  target: session.title,
  title: session.title,
  ...liveOf(data, session.id),
  ...usageLimitOf(data, session.id),
  waiting: NO_WAITING,
});

const greetingOf = (agent: AgentRow): string =>
  agent.about === undefined
    ? "Send a message to start the conversation."
    : `Hi, I'm ${agent.name}. ${agent.about}`;

const agentSubject = (
  data: PreviewData,
  agent: AgentRow,
): ConversationSubject => {
  const home = agent.homeSessionId ?? agent.id;
  const messages = data.conversations[home] ?? NO_MESSAGES;
  return {
    emptyHeading: `Chat with ${agent.name}`,
    emptyLine: greetingOf(agent),
    key: `agent:${agent.id}`,
    kind: "agent",
    mark: agentMark(agent),
    messages,
    picker: agentPickerOf(data, agent, home),
    running: runningIn(data, messages),
    scope: scopeOf(data, agent),
    suggestions: agent.suggestions ?? NO_SUGGESTIONS,
    title: agent.name,
    ...liveOf(data, home),
    ...usageLimitOf(data, agent.homeSessionId),
    waiting: NO_WAITING,
  };
};

/**
 * The Session a conversation shows: a Session's own, an Agent's home Session
 * or a Project's manager Session. None for a new Session, nor for a chat
 * whose first message has not started its Session yet.
 */
export const conversationSessionOf = (
  data: PreviewData,
  ref: ConversationRef,
): string | undefined => {
  switch (ref.kind) {
    case "agent":
      return agentIn(data, ref.agentId)?.homeSessionId;
    case "new":
      return undefined;
    case "project":
      return data.projects.find(({ id }) => id === ref.projectId)
        ?.managerSessionId;
    case "session":
      return ref.sessionId;
  }
};

/** The subject for a reference, or `undefined` when the Project, Session or Agent is not in the data. */
export const subjectOf = (
  data: PreviewData,
  ref: ConversationRef,
): ConversationSubject | undefined => {
  if (ref.kind === "agent") {
    const agent = agentIn(data, ref.agentId);
    return agent === undefined ? undefined : agentSubject(data, agent);
  }
  if (ref.kind === "session") {
    const session = sessionIn(data, ref.sessionId);
    return session === undefined ? undefined : sessionSubject(data, session);
  }
  const project = data.projects.find(({ id }) => id === ref.projectId);
  return project === undefined
    ? undefined
    : projectSubject(data, project, ref.kind);
};
