import {
  type SessionCreateParameters,
  sessionCreateParametersSchema,
} from "@maiaos/sdk";

import type { HarnessOption } from "../composer";
import type { ProjectSummary } from "../projects";

/** What a person typed and picked in the New Session dialog. An empty `harnessId` leaves the choice to the Node. */
export type NewSessionDraft = {
  readonly harnessId: string;
  readonly projectId: string;
  readonly title: string;
};

/** What the dialog offers: the Projects the app read, and the harnesses the Node found, when it let this session read them. */
export type NewSessionData = {
  readonly harnesses?: readonly HarnessOption[];
  readonly projects: readonly ProjectSummary[];
};

/** What the page sends once the Node names the Project's Workspace. */
export type NewSessionRequest = {
  readonly executor?: string;
  readonly projectId: string;
  readonly title?: string;
};

/** Why a field holds the request back, in the words a person reads. */
export type NewSessionProblems = {
  readonly project?: string;
  readonly title?: string;
};

/** The dialog's reading of a draft: what it offers, what is wrong, and the request when nothing is. */
export type NewSessionForm = {
  /** The harnesses to offer; absent when the Node supplied none, and the dialog then shows no selector. */
  readonly harnesses?: readonly HarnessOption[];
  readonly problems: NewSessionProblems;
  readonly request?: NewSessionRequest;
};

/** What the dialog says until the person picks a Project the app read. */
export const PROJECT_REQUIRED = "Choose the Project to create the Session in.";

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

/**
 * The one reading of the New Session form. The Project must be one the app
 * read. The title is optional: the form trims it, leaves an empty one out,
 * and checks any other against `session.create`'s own schema. The harness
 * selector appears when the Node listed harnesses; an empty choice, or one
 * the Node no longer lists, leaves the executor to the Node.
 */
export const newSessionForm = (
  draft: NewSessionDraft,
  { harnesses, projects }: NewSessionData,
): NewSessionForm => {
  const offered =
    harnesses === undefined || harnesses.length === 0 ? undefined : harnesses;
  const project = projects.find(({ id }) => id === draft.projectId);
  const title = draft.title.trim();
  const harness = offered?.find(({ id }) => id === draft.harnessId);
  const problems: NewSessionProblems = {
    ...(project === undefined ? { project: PROJECT_REQUIRED } : {}),
    ...(title === "" ? {} : withTitle(titleProblem(title))),
  };
  const valid = problems.project === undefined && problems.title === undefined;
  return {
    ...(offered === undefined ? {} : { harnesses: offered }),
    problems,
    ...(valid && project !== undefined
      ? {
          request: {
            ...(harness === undefined ? {} : { executor: harness.id }),
            projectId: project.id,
            ...(title === "" ? {} : { title }),
          },
        }
      : {}),
  };
};

const withTitle = (problem: string | undefined): NewSessionProblems =>
  problem === undefined ? {} : { title: problem };

/** One send of the dialog: the request and the command ID it went under. */
export type Attempt = {
  readonly commandId: string;
  readonly request: NewSessionRequest;
};

const sameRequest = (left: NewSessionRequest, right: NewSessionRequest) =>
  left.projectId === right.projectId &&
  left.title === right.title &&
  left.executor === right.executor;

/**
 * The command ID to send `request` under: the last attempt's when it sent the
 * same request, so a retry replays the same command and the Node answers it
 * once; none for a changed request, which takes a fresh ID.
 */
export const retryCommandId = (
  last: Attempt | undefined,
  request: NewSessionRequest,
): string | undefined =>
  last !== undefined && sameRequest(last.request, request)
    ? last.commandId
    : undefined;

/** The `session.create` parameters of a request, in the Workspace the Node named. */
export const createParameters = (
  { executor, title }: NewSessionRequest,
  workspaceId: string,
  commandId: string,
): SessionCreateParameters => ({
  commandId,
  ...(executor === undefined ? {} : { executor }),
  expectedRevision: "0",
  ...(title === undefined ? {} : { title }),
  workspaceId,
});
