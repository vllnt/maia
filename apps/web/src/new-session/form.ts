import {
  MAX_TURN_INPUT_BYTES,
  sessionCreateParametersSchema,
  type SessionCreationInput,
  type SessionCreationOperation,
  type SessionCreationOutcome,
  type SessionCreationPlan,
} from "@maiaos/sdk";

import type { HarnessOption } from "../composer";
import { EMPTY_GOAL, type GoalDraft, readGoalDraft } from "../goal";
import type { ProjectSummary } from "../projects";

/** What a person typed and picked in the New Session dialog. An empty `harnessId` leaves the choice to the Node. */
export type NewSessionDraft = {
  /** The Session's first goal and its definition of done; absent or empty, the Session starts with none. */
  readonly goal?: GoalDraft;
  readonly harnessId: string;
  readonly message: string;
  readonly projectId: string;
  readonly title: string;
};

/** What the dialog offers: the Projects the app read, and the harnesses the Node found, when it let this session read them. */
export type NewSessionData = {
  readonly harnesses?: readonly HarnessOption[];
  readonly projects: readonly ProjectSummary[];
};

/** Why a field holds the Session back, in the words a person reads now. */
export type NewSessionProblems = {
  readonly goal?: string;
  readonly message?: string;
  readonly project?: string;
  readonly title?: string;
};

/** What the SDK's session-creation flow takes from the dialog: one Session of a Project with the message as its first turn. */
export type NewSessionInput = SessionCreationInput & {
  readonly projectId: string;
};

/** The dialog's reading of a draft: what it offers, what to say is wrong, and the SDK's input when nothing is. */
export type NewSessionForm = {
  /** The harnesses to offer; absent when the Node supplied none, and the dialog then shows no selector. */
  readonly harnesses?: readonly HarnessOption[];
  readonly input?: NewSessionInput;
  readonly problems: NewSessionProblems;
};

/** What the dialog says until the person picks a Project the app read. */
export const PROJECT_REQUIRED = "Choose the Project to start the Session in.";

/** What the dialog says until the person writes a first message. */
export const MESSAGE_REQUIRED = "Write the first message for the Session.";

/** What the dialog says about a message over the bound of one turn. */
export const MESSAGE_TOO_LONG = `The first message is over the ${String(MAX_TURN_INPUT_BYTES)} bytes one turn takes.`;

/** Stands in for the ids the Node gives at send time, so the operation's own schema checks the title. */
const PLACEHOLDER = {
  commandId: "command_draft",
  expectedRevision: "0",
  workspaceId: "workspace_draft",
} as const;

/** The first line of the schema's own words, as a sentence about the title. */
const titleProblem = (title: string): string | undefined => {
  const checked = sessionCreateParametersSchema.safeParse({
    ...PLACEHOLDER,
    title,
  });
  if (checked.success) return undefined;
  const { error } = checked;
  const words = error instanceof Error ? error.message : String(error);
  const [first = ""] = words.split("\n");
  return `The title must be ${first.replace(/^Expected /u, "")}.`;
};

const utf8 = new TextEncoder();

/** A turn's bound counts UTF-8 bytes, as the SDK and `turn.send` count them. */
const tooLong = (message: string) =>
  utf8.encode(message).byteLength > MAX_TURN_INPUT_BYTES;

const present = (
  key: keyof NewSessionProblems,
  problem: string | undefined,
): NewSessionProblems => (problem === undefined ? {} : { [key]: problem });

/**
 * A draft as the form reads it: the texts trimmed, and the Project and the
 * harness by their IDs when the app offers them, else empty.
 */
type Reading = {
  readonly executor: string;
  readonly goal: ReturnType<typeof readGoalDraft>;
  readonly message: string;
  readonly projectId: string;
  readonly title: string;
};

const messageProblem = (message: string, attempted: boolean) => {
  if (tooLong(message)) return MESSAGE_TOO_LONG;
  return attempted && message === "" ? MESSAGE_REQUIRED : undefined;
};

const problemsOf = (
  { goal, message, projectId, title }: Reading,
  attempted: boolean,
): NewSessionProblems => ({
  ...present(
    "goal",
    attempted && goal.status === "invalid" ? goal.problem : undefined,
  ),
  ...present("message", messageProblem(message, attempted)),
  ...present(
    "project",
    attempted && projectId === "" ? PROJECT_REQUIRED : undefined,
  ),
  ...present("title", title === "" ? undefined : titleProblem(title)),
});

const inputOf = ({
  executor,
  goal,
  message,
  projectId,
  title,
}: Reading): NewSessionInput | undefined => {
  const valid =
    goal.status === "ready" &&
    message !== "" &&
    !tooLong(message) &&
    (title === "" || titleProblem(title) === undefined);
  return projectId === "" || !valid || goal.status !== "ready"
    ? undefined
    : {
        projectId,
        session: {
          ...(executor === "" ? {} : { executor }),
          ...(goal.goal === undefined ? {} : { goal: goal.goal }),
          ...(title === "" ? {} : { title }),
        },
        split: "whole",
        text: message,
      };
};

/**
 * The one reading of the New Session form. The Project must be one the app
 * read and the first message must hold text within the bound of a turn. The
 * title is optional: the form trims it, leaves an empty one out, and checks
 * any other against `session.create`'s own schema. So is the goal, with its
 * definition of done (`readGoalDraft`). The harness selector
 * appears when the Node listed harnesses; an empty choice, or one the Node no
 * longer lists, leaves the executor to the Node. The form names a missing
 * Project or message once the person pressed Start Session (`attempted`),
 * and a title or message the Node cannot take at once.
 */
export const newSessionForm = (
  draft: NewSessionDraft,
  { harnesses, projects }: NewSessionData,
  attempted = false,
): NewSessionForm => {
  const offered =
    harnesses === undefined || harnesses.length === 0 ? undefined : harnesses;
  const reading: Reading = {
    executor: offered?.find(({ id }) => id === draft.harnessId)?.id ?? "",
    goal: readGoalDraft(draft.goal ?? EMPTY_GOAL),
    message: draft.message.trim(),
    projectId: projects.find(({ id }) => id === draft.projectId)?.id ?? "",
    title: draft.title.trim(),
  };
  const input = inputOf(reading);
  return {
    ...(offered === undefined ? {} : { harnesses: offered }),
    ...(input === undefined ? {} : { input }),
    problems: problemsOf(reading, attempted),
  };
};

/**
 * One run of the dialog: the input, the plan the SDK made of it, whose
 * command IDs it minted once, and the outcome of the run, once it has one.
 */
export type Attempt = {
  readonly input: NewSessionInput;
  readonly outcome?: SessionCreationOutcome;
  readonly plan: SessionCreationPlan;
};

const sameInput = (left: NewSessionInput, right: NewSessionInput) =>
  left.projectId === right.projectId &&
  left.text === right.text &&
  left.session.title === right.session.title &&
  left.session.executor === right.session.executor;

/**
 * Whether the last run may have made a Session: the Node named one, or it
 * did not answer a step. The dialog then holds its fields, because a changed
 * input would take new command IDs and make a second Session.
 */
export const sessionMayExist = (last?: Attempt): boolean =>
  last?.outcome !== undefined &&
  (last.outcome.sessionId !== undefined || last.outcome.stage === "unknown");

/** What the next press of the button runs: the input, and the attempt to pick up for the same Session. */
export type NextRun = {
  readonly input: NewSessionInput;
  readonly resume?: Attempt;
};

/**
 * The run a press starts. A run that may have made a Session runs again,
 * whatever the form holds. After a run that made none, the
 * same input picks its plan up, so the Node answers the same commands once,
 * and a changed input starts over. Nothing runs while the form is invalid.
 */
export const nextRun = (
  last?: Attempt,
  input?: NewSessionInput,
): NextRun | undefined => {
  if (last !== undefined && sessionMayExist(last))
    return { input: last.input, resume: last };
  if (input === undefined) return undefined;
  return last !== undefined && sameInput(last.input, input)
    ? { input, resume: last }
    : { input };
};

/** Where a run stands, as the SDK's progress reports it. */
export type Step =
  "creating" | "preparing" | "resuming" | "sending" | "starting" | "waiting";

/** What the dialog says while each step runs. */
export const STEP_TEXT: Readonly<Record<Step, string>> = {
  creating: "Creating the Session…",
  preparing: "Reading the Project's Workspace…",
  resuming: "Picking up where the last try stopped…",
  sending: "Sending the first message…",
  starting: "Starting the Session…",
  waiting: "Waiting for the Session to run…",
};

/**
 * The step in flight for an outcome the SDK published; none yet means the
 * SDK still makes the plan. A retry replays the kept requests, so its outcome
 * reads `refused` or `unknown` until the Node answers the first one again,
 * and skips the wait when the turn was already sent once.
 */
export const runningStep = (outcome?: SessionCreationOutcome): Step => {
  if (outcome === undefined) return "preparing";
  switch (outcome.stage) {
    case "created":
      return "starting";
    case "pending":
      return "creating";
    case "refused":
    case "unknown":
      return "resuming";
    case "running":
    case "sent":
      return "sending";
    case "started":
      return outcome.sent.send === undefined ? "waiting" : "sending";
  }
};

/** The step that failed, named for a person; the plan's one read is `workspace.list`. */
export const FAILED_STEP: Readonly<
  Record<"workspace.list" | SessionCreationOperation, string>
> = {
  ["session.create"]: "Creating the Session failed.",
  ["session.show"]: "The Session did not run.",
  ["session.start"]: "Starting the Session failed.",
  ["turn.send"]: "Sending the first message failed.",
  ["workspace.list"]: "Reading the Project's Workspace failed.",
};

/** Said when a step failed and nothing gave a reason. */
export const NO_REASON = "The Node gave no reason.";

/** A Session of the Node, and the Project it belongs to. */
export type StartedSession = {
  readonly projectId: string;
  readonly sessionId: string;
};

/** A run that stopped: the step, why, and the Session the Node made before it, if any. */
export type StartFailure = {
  /** The Session the Node made before the run stopped. */
  readonly session?: StartedSession;
  /** The step that failed, as a sentence. */
  readonly step: string;
  /** Why, in the Node's words when it gave some. */
  readonly text: string;
};

const SESSION_STATE = /^session_(?<state>.+)$/u;

/** A Session that never ran, in the state `session.show` last reported. */
const stateText = (code: string | undefined): string | undefined => {
  const state = code === undefined ? undefined : SESSION_STATE.exec(code);
  return state?.groups?.state === undefined
    ? undefined
    : `The Session is ${state.groups.state}, not running.`;
};

/**
 * What to show for an outcome that stopped. The words are, in order: the
 * Node's text for the refused request (`nodeText`), the failure the Session
 * recorded, the state it stayed in, then `NO_REASON`.
 */
export const failureOf = (
  { projectId }: NewSessionInput,
  { error, sessionId }: SessionCreationOutcome,
  nodeText?: string,
): StartFailure => ({
  ...(sessionId === undefined ? {} : { session: { projectId, sessionId } }),
  step: FAILED_STEP[error?.operationId ?? "session.create"],
  text:
    nodeText ?? error?.failure?.message ?? stateText(error?.code) ?? NO_REASON,
});

/** What to show when the plan was not made: no request but `workspace.list` went out. */
export const planFailure = (text: string): StartFailure => ({
  step: FAILED_STEP["workspace.list"],
  text,
});

/** What to show when the run itself stopped, outside any step of the Node. */
export const stoppedRun = (text = NO_REASON): StartFailure => ({
  step: "The run stopped.",
  text,
});

/** Where the dialog's run stands: not started, on a step, or stopped with the attempt a retry picks up. */
export type RunState =
  | {
      readonly attempt?: Attempt;
      readonly failure: StartFailure;
      readonly status: "failed";
    }
  | { readonly status: "idle" }
  | { readonly status: "running"; readonly step: Step };

/** The attempt the next press picks up: the one a stopped run kept. */
export const keptAttempt = (state: RunState): Attempt | undefined =>
  state.status === "failed" ? state.attempt : undefined;
