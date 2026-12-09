import {
  type BotConfirmationRequired,
  EXECUTOR_IDS,
  INVOCATION_CONTEXT_SCHEMA_VERSION,
  type InvocationContextShowResult,
  invocationContextShowResultSchema,
  type LocalNodeSuccessResult,
  type ProjectGuardShowResult,
  SESSION_ROLE_DENIED_ERROR_CODE,
  SESSION_ROLE_OPERATIONS,
  SESSION_TOOL_GROUP_IDS,
  type SessionCreateResult,
  type SessionListResult,
  type SessionSearchParameters,
  type SessionSearchResult,
  type SessionToolGroup,
  type SessionToolsShowParameters,
  type SessionToolsShowResult,
  showSessionTools,
  type TurnShowResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { type ApprovalService, isApprovalRequest } from "../approval/index.js";
import {
  type BoardStore,
  executeSessionBoardRequest,
  isBoardRequest,
} from "../board/index.js";
import {
  type BrowserRequest,
  type BrowserService,
  isBrowserRequest,
} from "../browser/index.js";
import {
  executeGithubRequestAs,
  type GithubRequestServices,
  type GithubResult,
} from "../github/index.js";
import {
  type GoalDatabaseOperations,
  type GoalRequest,
  type GoalSteer,
  isGoalRequest,
  steerChangedGoal,
} from "../goal/index.js";
import type { InboxService } from "../inbox/index.js";
import {
  isPortLeaseRequest,
  type PortLeaseRequest,
  type PortLeaseService,
} from "../port-lease/index.js";
import type { ProjectKnowledgeSearchResult } from "../project-knowledge/index.js";
import {
  isProjectPageRequest,
  type ProjectPageDatabaseOperations,
  withLiveBlocks,
} from "../project-page/index.js";
import type { RoutineRequest, RoutineResult } from "../routine/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { SessionControlRequest } from "../runtime/node-api/request/index.js";
import {
  requireNamedCustody,
  type SecretRecords,
  type SecretUseService,
} from "../secret/index.js";
import type { SecretStoreService } from "../secret-store/index.js";
import {
  executeSessionMailboxRequest,
  isSessionMailboxRequest,
  listSessionsWithAttention,
  type NotifyMessageRecipient,
  type SessionCreator,
  type SessionListServices,
} from "../session/application/index.js";
import {
  executeSessionBackgroundRequest,
  type SessionBackgroundRequest,
  type SessionBackgroundServices,
} from "../session/background/index.js";
import type {
  SessionMailboxDatabaseOperations,
  SessionToolSelection,
} from "../session/index.js";
import type { SessionPrincipal } from "../session-credential/index.js";
import {
  isManagerLineage,
  type SessionLineage,
  type SessionSubtree,
} from "../session-guard/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";

import {
  executeOwnTriggers,
  isOwnTriggerRequest,
  type SessionTriggerServices,
} from "./session-triggers/index.js";

type ChildCreateRequest = Extract<
  SessionControlRequest,
  { readonly method: "session.create" }
>;

/** What an orchestrator does to the queue of a child: by the child's Session, or by one of its turns. */
export type ChildQueueRequest = Extract<
  SessionControlRequest,
  {
    readonly method:
      | "turn.cancel"
      | "turn.queue.edit"
      | "turn.queue.list"
      | "turn.queue.promote";
  }
>;

/** What an orchestrator does to a Session it already has, aimed at its own children. */
export type ChildDriveRequest =
  | ChildQueueRequest
  | Extract<
      SessionControlRequest,
      {
        readonly method:
          "session.show" | "session.start" | "session.stop" | "turn.send";
      }
    >;

const CHILD_QUEUE_METHODS: ReadonlySet<string> = new Set([
  "turn.cancel",
  "turn.queue.edit",
  "turn.queue.list",
  "turn.queue.promote",
]);

export const isChildQueueRequest = (
  request: SessionControlRequest,
): request is ChildQueueRequest => CHILD_QUEUE_METHODS.has(request.method);

const isChildDriveRequest = (
  request: SessionControlRequest,
): request is ChildDriveRequest =>
  isChildQueueRequest(request) ||
  request.method === "session.show" ||
  request.method === "session.start" ||
  request.method === "session.stop" ||
  request.method === "turn.send";

/** What a Session principal's operations reach; each one stays within the Session's scope. */
export type SessionPrincipalServices = {
  readonly approvals: ApprovalService;
  /** Background jobs of the Session itself or its children, through the runtime hosting each. */
  readonly background: SessionBackgroundServices;
  readonly board: BoardStore;
  readonly browser?: BrowserService;
  /** The spawn depth cap admits a child of this Session (D-338). */
  readonly capsAdmitChild: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  readonly createChild: (
    request: ChildCreateRequest,
    creator: SessionCreator,
  ) => Effect.Effect<SessionCreateResult, NodeRuntimeError>;
  /** Runs the operation as `actorId`, so its receipt names the Session. */
  readonly driveChild: (
    request: ChildDriveRequest,
    actorId: string,
  ) => Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError>;
  /** The Session's own pull requests; absent where the Node keeps no GitHub state. */
  readonly github?: GithubRequestServices;
  /** The goals of the principal's own children, changed as the parent (X2b), and the Project's goals it may list. */
  readonly goals: Pick<
    GoalDatabaseOperations,
    "executeGoalRequest" | "listSessionGoals"
  >;
  readonly mailbox: SessionMailboxDatabaseOperations;
  /** Wakes a message's recipient; absent where the Node queues no wake. */
  readonly notifyMessageRecipient?: NotifyMessageRecipient;
  /** The Pages of the Session's own Project, as the Session; the store checks keepers and editors. */
  readonly pages: Pick<
    ProjectPageDatabaseOperations,
    "executeSessionPageRequest"
  >;
  readonly portLeases?: PortLeaseService;
  /** Posts a Session's must-read text for its person (MUSTREAD-1). */
  readonly postToInbox: InboxService["post"];
  /** A fork, switch, ship or merge preview, run as the person to check it before a proposal stores it. */
  readonly previewSuccessor: (
    request: PersonProposal,
  ) => Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError>;
  /** Stores a Session's proposal for its person to confirm from the inbox. */
  readonly propose: InboxService["propose"];
  readonly readLineage: (
    sessionId: string,
  ) => Effect.Effect<SessionLineage, NodeRuntimeError>;
  /** Routine reads, as `actorId`; the Session's own Project scopes them. */
  readonly readRoutines: (
    actorId: string,
    request: RoutineReadRequest,
  ) => Effect.Effect<RoutineResult, NodeRuntimeError>;
  /** The Session's children and whether the Project's depth guard admits another. */
  readonly readSubtree: (
    sessionId: string,
  ) => Effect.Effect<SessionSubtree, NodeRuntimeError>;
  /** The tool groups the Session's create stored; none when it took the defaults. */
  readonly readToolSelection: (
    sessionId: string,
  ) => Effect.Effect<SessionToolSelection | undefined, NodeRuntimeError>;
  readonly searchProjectKnowledge: (
    projectId: string,
    parameters: { readonly limit?: number; readonly query: string },
  ) => Effect.Effect<ProjectKnowledgeSearchResult, NodeRuntimeError>;
  readonly searchSessions: (
    input: SessionSearchParameters,
  ) => Effect.Effect<SessionSearchResult, NodeRuntimeError>;
  /** Cards a Session posts to ask a person for a secret by name. */
  readonly secretRecords: SecretRecords;
  /** The Node's secret store; a request fails closed unless it can hold a secret set by name. */
  readonly secretStore?: SecretStoreService;
  /** One-use references and the requests that use them; absent, both fail closed. */
  readonly secretUse?: SecretUseService;
  readonly sessions: SessionListServices;
  readonly showProjectGuard: (
    projectId: string,
  ) => Effect.Effect<ProjectGuardShowResult, NodeRuntimeError>;
  /** A Session's parent, through any link: lineage, a Node spawn or a delegation (A7). */
  readonly showSession: (sessionId: string) => Effect.Effect<
    {
      readonly session: {
        readonly executor?: { readonly kind: string };
        readonly parentSessionId?: string;
        readonly projectId: string;
      };
    },
    NodeRuntimeError
  >;
  readonly showTurn: (
    turnId: string,
  ) => Effect.Effect<TurnShowResult, NodeRuntimeError>;
  /** Hands a child's running turn the goal its parent changed. */
  readonly steerGoal: GoalSteer;
  /** The Session's own triggers, as the Session; the request path checks whose they are. */
  readonly triggers: SessionTriggerServices;
};

const PERSON_PROPOSALS = new Set([
  "pr.merge.preview",
  "session.fork.preview",
  "session.git.ship.preview",
  "session.switch.preview",
]);

type PersonProposal = Extract<
  SessionControlRequest,
  {
    readonly method:
      | "pr.merge.preview"
      | "session.fork.preview"
      | "session.git.ship.preview"
      | "session.switch.preview";
  }
>;

const isPersonProposal = (
  request: SessionControlRequest,
): request is PersonProposal => PERSON_PROPOSALS.has(request.method);

type RoutineReadRequest = Extract<
  RoutineRequest,
  { readonly method: "routine.list" | "routine.runs" | "routine.show" }
>;

/** Receipts name the Session that acted, never the operator. */
export const sessionActorId = (principal: SessionPrincipal): string =>
  `actor_${principal.sessionId}`;

const roleDenied = (principal: SessionPrincipal, message: string) =>
  Effect.fail(
    makeNodeRuntimeError(
      SESSION_ROLE_DENIED_ERROR_CODE,
      `The ${principal.role} role of this Session credential ${message}`,
    ),
  );

/** The ids a Session works within; a Session of no Project names none. */
const relatedIds = (principal: SessionPrincipal) => ({
  ...(principal.projectId.length > 0 ? { projectId: principal.projectId } : {}),
  sessionId: principal.sessionId,
  workspaceId: principal.workspaceId,
});

const showContext = (
  principal: SessionPrincipal,
): Effect.Effect<InvocationContextShowResult, NodeRuntimeError> =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "The Session invocation context is invalid.",
      ),
    try: () =>
      invocationContextShowResultSchema.parse({
        actorId: sessionActorId(principal),
        allowedActions: [...SESSION_ROLE_OPERATIONS[principal.role]],
        attachmentUsed: false,
        contextRevision: "1",
        credential: "session",
        expiresAt: principal.expiresAt,
        issuedAt: principal.issuedAt,
        method: "context.show",
        principal: { id: principal.sessionId, kind: "session" },
        related: relatedIds(principal),
        role: principal.role,
        schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
      }),
  });

/** A Session drives its own browser; receipts name the Session. */
const executeOwnBrowser = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: BrowserRequest,
) =>
  services.browser === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "browser_not_installed",
          "This Node runs no browser.",
        ),
      )
    : services.browser.execute(
        { actorId: sessionActorId(principal), sessionId: principal.sessionId },
        request,
      );

const executePortLease = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: PortLeaseRequest,
) =>
  services.portLeases === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node does not lease ports.",
        ),
      )
    : services.portLeases.execute(
        {
          actorId: sessionActorId(principal),
          principalId: principal.sessionId,
          sessionId: principal.sessionId,
        },
        request,
      );

/**
 * A child stays in its parent's Workspace; with a base ref the Node gives it
 * its own writable worktree there. The depth and live-children guards and the
 * Connection's Session cap still bound it (D-151).
 */
const createChild = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: ChildCreateRequest,
) =>
  request.parameters.workspaceId === principal.workspaceId
    ? services.createChild(request, {
        actorId: sessionActorId(principal),
        parentSessionId: principal.sessionId,
      })
    : roleDenied(principal, "creates children in its own Workspace only.");

/**
 * Passes for a direct child of the principal. A Session that is not its
 * child, or does not exist, is `role_denied` alike, so a refusal reveals
 * nothing about other Sessions.
 */
const requireOwnChild = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  sessionId: string,
) =>
  services
    .readLineage(sessionId)
    .pipe(
      Effect.flatMap(({ parentSessionId }) =>
        parentSessionId === principal.sessionId
          ? Effect.void
          : roleDenied(principal, "reaches its own child Sessions only."),
      ),
    );

/**
 * A turn belongs to its Session, so reading it takes that Session to be the
 * principal's child. An unknown turn is `role_denied` too, like an unknown child.
 */
const showChildTurn = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  turnId: string,
) =>
  services.showTurn(turnId).pipe(
    Effect.catchIf(
      (error) => error.code === "resource_not_found",
      () => roleDenied(principal, "reaches its own child Sessions only."),
    ),
    Effect.tap((shown) =>
      requireOwnChild(services, principal, shown.turn.sessionId),
    ),
  );

/**
 * A child's turn, read by its parent: a child through any parent link, the
 * person's spawn or delegation as much as the parent's own create, since each
 * wakes the parent with the turn's ID. Steering a child keeps to the children
 * the parent created (`showChildTurn`).
 */
const readChildTurn = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  turnId: string,
) => {
  const denied = () =>
    roleDenied(principal, "reaches its own child Sessions only.");
  return services.showTurn(turnId).pipe(
    Effect.catchIf((error) => error.code === "resource_not_found", denied),
    Effect.tap((shown) =>
      services
        .showSession(shown.turn.sessionId)
        .pipe(
          Effect.flatMap(({ session }) =>
            session.parentSessionId === principal.sessionId
              ? Effect.void
              : denied(),
          ),
        ),
    ),
  );
};

/** An orchestrator shows, starts, steers and stops its own children, and changes their queues, and no other Session. */
const driveChild = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: ChildDriveRequest,
) =>
  ("turnId" in request.parameters
    ? showChildTurn(services, principal, request.parameters.turnId)
    : requireOwnChild(services, principal, request.parameters.sessionId)
  ).pipe(
    Effect.andThen(services.driveChild(request, sessionActorId(principal))),
  );

type ApprovalRequest = Extract<
  SessionControlRequest,
  { readonly method: `approval.${string}` }
>;

/**
 * Passes for an approval of a child's Session. The owner comes first and
 * the record second, so a foreign or unknown approval is `role_denied` alike
 * and its record is never read.
 */
const requireChildApproval = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  approvalId: string,
) =>
  services.approvals.sessionOf(approvalId).pipe(
    Effect.catchIf(
      (error) => error.code === "resource_not_found",
      () => roleDenied(principal, "reaches its own child Sessions only."),
    ),
    Effect.flatMap((sessionId) =>
      requireOwnChild(services, principal, sessionId),
    ),
    Effect.andThen(services.approvals.show(approvalId)),
  );

/**
 * A supervising orchestrator reads its children's approvals and answers their
 * questions (D-186), which is all it may do with them: the digest, expiry and replay checks are
 * the ones a person meets, and the receipt names the Session.
 */
const superviseChildApproval = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: ApprovalRequest,
) => {
  if (request.method === "approval.list") {
    const { sessionId } = request.parameters;
    return sessionId === undefined
      ? roleDenied(principal, "lists approvals of one child Session at a time.")
      : requireOwnChild(services, principal, sessionId).pipe(
          Effect.andThen(services.approvals.list(request.parameters)),
        );
  }
  if (request.method === "approval.show")
    return requireChildApproval(
      services,
      principal,
      request.parameters.approvalId,
    );
  const { parameters } = request;
  return requireChildApproval(services, principal, parameters.approvalId).pipe(
    Effect.flatMap(({ approval }) =>
      approval.kind === "question" && parameters.decision === "answer"
        ? services.approvals.respond(sessionActorId(principal), parameters)
        : roleDenied(principal, "answers its child Sessions' questions only."),
    ),
  );
};

/**
 * A Session principal lists its whole Project, but `approval.show` denies it
 * its siblings' and parent's prompts, so a listing carries each Session's
 * status and never the prompt behind it. Its board is its own Workspace's,
 * so a Session in another Workspace lists without its held tasks.
 */
const withinReach = (
  page: SessionListResult,
  workspaceId: string,
): SessionListResult => ({
  ...page,
  items: page.items.map(
    ({ heldTaskCount, heldTasks, prompt: _, ...session }) =>
      session.workspaceId === workspaceId &&
      heldTaskCount !== undefined &&
      heldTasks !== undefined
        ? { ...session, heldTaskCount, heldTasks }
        : session,
  ),
});

const listProjectSessions = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<SessionControlRequest, { readonly method: "session.list" }>,
) => {
  const projectId = principal.projectId;
  if (typeof projectId !== "string" || projectId.length === 0)
    return roleDenied(principal, "has no resolved Project scope.");
  if (
    request.parameters.projectId !== undefined &&
    request.parameters.projectId !== projectId
  )
    return roleDenied(principal, "lists Sessions in its own Project only.");
  return listSessionsWithAttention(services.sessions, {
    ...request.parameters,
    projectId,
  }).pipe(Effect.map((page) => withinReach(page, principal.workspaceId)));
};

const showOwnProjectGuard = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<
    SessionControlRequest,
    { readonly method: "project.guard.show" }
  >,
) =>
  request.parameters.projectId === principal.projectId
    ? services.showProjectGuard(principal.projectId)
    : roleDenied(principal, "reads its own Project's guards only.");

/**
 * A Session searches its own Project's knowledge files and no other's. The
 * Project comes from the credential; a `projectId` parameter has to agree
 * with it, and any other is `role_denied`.
 */
const searchOwnProjectKnowledge = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<
    SessionControlRequest,
    { readonly method: "project.knowledge.search" }
  >,
) =>
  request.parameters.projectId === undefined ||
  request.parameters.projectId === principal.projectId
    ? services.searchProjectKnowledge(principal.projectId, request.parameters)
    : roleDenied(principal, "searches its own Project's knowledge only.");

/**
 * A Session searches the titles and messages of its own Project's Sessions
 * and no other's (SEARCH-ALL-NODES). The Project comes from the credential; a
 * `projectId` parameter has to agree with it, and any other is `role_denied`.
 */
const searchOwnProjectSessions = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<
    SessionControlRequest,
    { readonly method: "session.search" }
  >,
) => {
  const projectId = principal.projectId;
  if (typeof projectId !== "string" || projectId.length === 0)
    return roleDenied(principal, "has no resolved Project scope.");
  return request.parameters.projectId === undefined ||
    request.parameters.projectId === projectId
    ? services.searchSessions({ ...request.parameters, projectId })
    : roleDenied(principal, "searches its own Project's Sessions only.");
};

/**
 * The goal of one of the principal's own children, read or changed as its
 * parent (D-334): the receipt and a marked line name the parent. Its own goal
 * and any other Session's are `role_denied` alike, so the Session never
 * marks its own work done.
 */
const executeChildGoal = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Exclude<GoalRequest, { readonly method: "goal.list" }>,
) =>
  services.showSession(request.parameters.sessionId).pipe(
    Effect.catchIf(
      (error) => error.code === "resource_not_found",
      () => roleDenied(principal, "reaches its own child Sessions only."),
    ),
    Effect.flatMap(({ session }) =>
      session.parentSessionId === principal.sessionId
        ? services.goals
            .executeGoalRequest(
              sessionActorId(principal),
              request,
              principal.sessionId,
            )
            .pipe(
              Effect.flatMap((result) =>
                steerChangedGoal(services.steerGoal, request, result),
              ),
            )
        : roleDenied(
            principal,
            "reaches the goals of its own child Sessions only.",
          ),
    ),
  );

/** A child's goal or approval, read or answered by its orchestrator, or its turn, read by its parent; any other operation is not the role's. */
const readOrSuperviseChild = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionControlRequest,
) => {
  if (isGoalRequest(request) && request.method !== "goal.list")
    return executeChildGoal(services, principal, request);
  if (isApprovalRequest(request))
    return superviseChildApproval(services, principal, request);
  return request.method === "turn.show"
    ? readChildTurn(services, principal, request.parameters.turnId)
    : roleDenied(principal, `does not allow ${request.method}.`);
};

/** The Session's own mailbox, as the Session. */
const executeOwnMailbox = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Parameters<typeof executeSessionMailboxRequest>[2],
) =>
  executeSessionMailboxRequest(
    {
      mailbox: services.mailbox,
      ...(services.notifyMessageRecipient === undefined
        ? {}
        : { notify: services.notifyMessageRecipient }),
    },
    {
      actorId: sessionActorId(principal),
      sessionId: principal.sessionId,
      workspaceId: principal.workspaceId,
    },
    request,
  );

type SessionSecretRequest = Extract<
  SessionControlRequest,
  {
    readonly method: "secret.http" | "secret.reference" | "secret.request";
  }
>;

const isSecretRequest = (
  request: SessionControlRequest,
): request is SessionSecretRequest =>
  request.method === "secret.http" ||
  request.method === "secret.reference" ||
  request.method === "secret.request";

const noSecretUse = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      "This Node sends no request with a secret.",
    ),
  );

/**
 * A Session's own secret work, always as the Session: a card that asks a
 * person for a secret by name, a one-use reference to one a person set, or
 * a request that spends that reference.
 */
const executeOwnSecret = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionSecretRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> => {
  const asker = {
    actorId: sessionActorId(principal),
    sessionId: principal.sessionId,
  };
  if (request.method === "secret.request")
    return requireNamedCustody(services.secretStore).pipe(
      Effect.andThen(() =>
        services.secretRecords.request(asker, request.parameters),
      ),
    );
  const use = services.secretUse;
  if (use === undefined) return noSecretUse();
  return request.method === "secret.reference"
    ? use.reference(principal.sessionId, request.parameters)
    : use.send(asker, request.parameters);
};

/**
 * The executors that list tools again when Maia's server says its list
 * changed, observed by running each one. Every other executor gets the
 * offered groups at once, since it could never load one later.
 */
const RELISTING_EXECUTORS: ReadonlySet<string> = new Set([
  EXECUTOR_IDS.claudeCode,
]);

const TOOL_GROUP_IDS: ReadonlySet<string> = new Set(SESSION_TOOL_GROUP_IDS);

const isSessionToolGroup = (value: string): value is SessionToolGroup =>
  TOOL_GROUP_IDS.has(value);

/** The groups a selection names that the protocol knows; the create checked each one. */
const chosenOf = (
  selection: SessionToolSelection | undefined,
): { readonly chosen?: readonly SessionToolGroup[] } =>
  selection?.tools === undefined
    ? {}
    : { chosen: selection.tools.filter(isSessionToolGroup) };

/** The Session a tool listing is for: its ID, its role and its Project. */
type ToolListingTarget = Pick<
  SessionPrincipal,
  "projectId" | "role" | "sessionId"
>;

/** What the Node reads to list one Session's tools. */
export type SessionToolReads = Pick<
  SessionPrincipalServices,
  | "capsAdmitChild"
  | "readLineage"
  | "readSubtree"
  | "readToolSelection"
  | "showSession"
>;

/** The facts the Node lists a Session's tools by: its lineage, its children, its record and its create's selection. */
export const sessionToolReads = (
  database: NodeDatabaseResource,
): SessionToolReads => ({
  capsAdmitChild: database.capsAdmitChildOf,
  readLineage: database.readSessionLineage,
  readSubtree: database.readSessionSubtree,
  readToolSelection: database.readSessionWorkerToolSelection,
  showSession: database.showSession,
});

/**
 * The Session's children and whether it may create one: its role, its
 * Project's depth guard and the Node's spawn depth cap all admit a child, as
 * the create transaction would decide.
 */
const readChildFacts = (reads: SessionToolReads, target: ToolListingTarget) =>
  Effect.zipWith(
    reads.readSubtree(target.sessionId),
    reads.capsAdmitChild(target.sessionId),
    ({ childDepthAdmitted, ...children }, capsAdmit) => ({
      ...children,
      canCreateChild:
        target.role === "orchestrator" && childDepthAdmitted && capsAdmit,
    }),
  );

/**
 * The tools the Node shows a Session now, from facts it owns: the role,
 * the Project, the place in the Session tree, the children and the
 * executor, then the groups the Session's create chose. A selection
 * narrows what starts loaded and never grants: the role gate still answers
 * every call.
 */
const showToolsOf = (
  reads: SessionToolReads,
  target: ToolListingTarget,
  load: SessionToolsShowParameters["load"],
): Effect.Effect<SessionToolsShowResult, NodeRuntimeError> =>
  Effect.all([
    reads.readLineage(target.sessionId),
    readChildFacts(reads, target),
    reads.showSession(target.sessionId),
    reads.readToolSelection(target.sessionId),
  ]).pipe(
    Effect.map(([lineage, childFacts, { session }, selection]) => ({
      ...showSessionTools(
        {
          ...childFacts,
          ...chosenOf(selection),
          manager: isManagerLineage(lineage),
          project: target.projectId.length > 0,
          relists:
            session.executor !== undefined &&
            RELISTING_EXECUTORS.has(session.executor.kind),
          role: target.role,
        },
        load,
      ),
      ...(selection?.mcpServers === undefined
        ? {}
        : { mcpServers: selection.mcpServers }),
    })),
  );

/** A Session reads its own tools; the Node refuses one that names another Session. */
const showOwnTools = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  { load, sessionId }: SessionToolsShowParameters,
): Effect.Effect<SessionToolsShowResult, NodeRuntimeError> =>
  sessionId === undefined || sessionId === principal.sessionId
    ? showToolsOf(services, principal, load)
    : roleDenied(principal, "reads only its own tools.");

/**
 * An operator reads the tools a named Session starts with, or holds now with
 * `load`: the same list the Session's own read returns, from the role its
 * lineage records and its Project.
 */
export const showSessionToolsAsOperator = (
  reads: SessionToolReads,
  { load, sessionId }: SessionToolsShowParameters,
): Effect.Effect<SessionToolsShowResult, NodeRuntimeError> =>
  sessionId === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "Name the Session whose tools to show.",
        ),
      )
    : Effect.flatMap(
        Effect.zip(reads.readLineage(sessionId), reads.showSession(sessionId)),
        ([{ role }, { session }]) =>
          showToolsOf(
            reads,
            { projectId: session.projectId, role, sessionId },
            load,
          ),
      );

type OwnPullRequestRequest = Extract<
  SessionControlRequest,
  {
    readonly method:
      | "pr.checks.log.read"
      | "pr.checks.rerun.preview"
      | "pr.link"
      | "pr.status"
      | "pr.unlink";
  }
>;

const OWN_PULL_REQUEST_METHODS: ReadonlySet<string> = new Set([
  "pr.checks.log.read",
  "pr.checks.rerun.preview",
  "pr.link",
  "pr.status",
  "pr.unlink",
]);

const isOwnPullRequestRequest = (
  request: SessionControlRequest,
): request is OwnPullRequestRequest =>
  OWN_PULL_REQUEST_METHODS.has(request.method);

/**
 * Passes for a live link of the principal's own Session. Another Session's
 * link, an unknown one and one unlinked already are `role_denied` alike, so a
 * refusal reveals nothing about other Sessions.
 */
const requireOwnLink = (
  github: GithubRequestServices,
  principal: SessionPrincipal,
  linkId: string,
) =>
  github.database
    .executeGithubRequest(sessionActorId(principal), {
      method: "pr.status",
      parameters: { sessionId: principal.sessionId },
    })
    .pipe(
      Effect.flatMap((status) =>
        status.method === "pr.status" &&
        status.statuses.some(({ link }) => link.linkId === linkId)
          ? Effect.void
          : roleDenied(
              principal,
              "reaches its own Session's pull requests only.",
            ),
      ),
    );

/** A retried unlink replays its first result before the ownership check, as a person's retry does. */
const unlinkOwnPullRequest = (
  github: GithubRequestServices,
  principal: SessionPrincipal,
  request: Extract<OwnPullRequestRequest, { readonly method: "pr.unlink" }>,
) => {
  const actorId = sessionActorId(principal);
  return github.database
    .replayGithubRequest(actorId, request)
    .pipe(
      Effect.flatMap((replayed) =>
        replayed === undefined
          ? requireOwnLink(github, principal, request.parameters.linkId).pipe(
              Effect.andThen(executeGithubRequestAs(github, actorId, request)),
            )
          : Effect.succeed(replayed),
      ),
    );
};

/** What a Session sees of a result: a rerun preview without the proof it could never confirm with. */
const withoutProof = (result: GithubResult): GithubResult => {
  if (result.method !== "pr.checks.rerun.preview") return result;
  const { proof: _unconfirmable, ...preview } = result;
  return preview;
};

/**
 * A check log read or a rerun preview of one of the Session's own links;
 * another link is `role_denied`. The preview binds the Session's actor, and
 * a person confirms, never a Session, so the Session gets no proof.
 */
const ownLinkChecks = (
  github: GithubRequestServices,
  principal: SessionPrincipal,
  request: Extract<
    OwnPullRequestRequest,
    { readonly method: "pr.checks.log.read" | "pr.checks.rerun.preview" }
  >,
) =>
  requireOwnLink(github, principal, request.parameters.linkId).pipe(
    Effect.andThen(
      executeGithubRequestAs(github, sessionActorId(principal), request),
    ),
    Effect.map(withoutProof),
  );

/**
 * The Session's own pull requests, as the Session: it links one to itself,
 * reads its own links and their check logs, previews a rerun and unlinks one
 * of them. Watching and confirming a rerun stay a person's call. A retried
 * unlink replays its first result before the ownership check, as a person's
 * retry does.
 */
const executeOwnPullRequests = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: OwnPullRequestRequest,
) => {
  const { github } = services;
  if (github === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node keeps no pull request links.",
      ),
    );
  if (request.method === "pr.unlink")
    return unlinkOwnPullRequest(github, principal, request);
  if (
    request.method === "pr.checks.log.read" ||
    request.method === "pr.checks.rerun.preview"
  )
    return ownLinkChecks(github, principal, request);
  return request.parameters.sessionId === principal.sessionId
    ? executeGithubRequestAs(github, sessionActorId(principal), request)
    : roleDenied(
        principal,
        "links and reads its own Session's pull requests only.",
      );
};

const isRoutineReadRequest = (
  request: SessionControlRequest,
): request is RoutineReadRequest =>
  request.method === "routine.list" ||
  request.method === "routine.runs" ||
  request.method === "routine.show";

const OWN_ROUTINES = "reads its own Project's routines only.";

/**
 * A routine of the principal's own Project, shown. Another Project's and an
 * unknown one are `role_denied` alike, so a refusal reveals nothing.
 */
const showOwnRoutine = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  routineId: string,
) =>
  services
    .readRoutines(sessionActorId(principal), {
      method: "routine.show",
      parameters: { routineId },
    })
    .pipe(
      Effect.catchIf(
        (error) => error.code === "resource_not_found",
        () => roleDenied(principal, OWN_ROUTINES),
      ),
      Effect.filterOrElse(
        (shown) =>
          shown.method === "routine.show" &&
          shown.routine.template.projectId === principal.projectId,
        () => roleDenied(principal, OWN_ROUTINES),
      ),
    );

/** The routine list of the Session's own Project, never another's. */
const listOwnRoutines = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<RoutineReadRequest, { readonly method: "routine.list" }>,
) =>
  (request.parameters.projectId ?? principal.projectId) === principal.projectId
    ? services.readRoutines(sessionActorId(principal), {
        ...request,
        parameters: { ...request.parameters, projectId: principal.projectId },
      })
    : roleDenied(principal, OWN_ROUTINES);

/**
 * A Session reads its own Project's routines as a person does: the list
 * holds that Project's alone, and it shows one routine, or lists its runs,
 * once the routine proves to be the Project's.
 */
const readOwnRoutines = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: RoutineReadRequest,
) => {
  const { projectId } = principal;
  if (typeof projectId !== "string" || projectId.length === 0)
    return roleDenied(principal, "has no resolved Project scope.");
  if (request.method === "routine.list")
    return listOwnRoutines(services, principal, request);
  const { routineId } = request.parameters;
  if (routineId === undefined)
    return roleDenied(
      principal,
      "reads the runs of one routine of its own Project at a time.",
    );
  const shown = showOwnRoutine(services, principal, routineId);
  return request.method === "routine.show"
    ? shown
    : shown.pipe(
        Effect.andThen(
          services.readRoutines(sessionActorId(principal), request),
        ),
      );
};

/**
 * The Pages of the Session's own Project. The store refuses another Project
 * with `role_denied` and decides from the Session's role and the Node's
 * record of its Agent which blocks it changes. A shown Page's `live` blocks
 * read as this Session would call each read: a read its role lacks is
 * `role_denied`, and every other runs through the same scoping.
 */
const executeOwnPages = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Parameters<
    SessionPrincipalServices["pages"]["executeSessionPageRequest"]
  >[1],
) =>
  services.pages
    .executeSessionPageRequest(
      {
        actorId: sessionActorId(principal),
        projectId: principal.projectId,
        role: principal.role,
        sessionId: principal.sessionId,
      },
      request,
    )
    .pipe(
      Effect.flatMap(
        withLiveBlocks({
          read: (bound) =>
            SESSION_ROLE_OPERATIONS[principal.role].includes(bound.method)
              ? executeSessionPrincipalRequest(services, principal, bound)
              : roleDenied(principal, `does not allow ${bound.method}.`),
          sessionId: principal.sessionId,
        }),
      ),
    );

/**
 * The goals of the Session's own Project it may read: its own and, for an
 * orchestrator, its children's. Another Project is `role_denied`.
 */
const listOwnGoals = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<SessionControlRequest, { readonly method: "goal.list" }>,
) =>
  principal.projectId.length > 0 &&
  request.parameters.projectId === principal.projectId
    ? services.goals.listSessionGoals(
        {
          kind: "session",
          role: principal.role,
          sessionId: principal.sessionId,
        },
        request.parameters,
      )
    : roleDenied(principal, "lists its own Project's goals only.");

/** A read of the Session's own Project: its guards, knowledge, goals or routines. */
const readOwnProject = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionControlRequest,
) => {
  if (request.method === "project.guard.show")
    return showOwnProjectGuard(services, principal, request);
  if (request.method === "project.knowledge.search")
    return searchOwnProjectKnowledge(services, principal, request);
  if (request.method === "session.search")
    return searchOwnProjectSessions(services, principal, request);
  if (request.method === "goal.list")
    return listOwnGoals(services, principal, request);
  return isRoutineReadRequest(request)
    ? readOwnRoutines(services, principal, request)
    : undefined;
};

/** What the person confirms a stored proposal with: its item, digest and expiry. */
const proposalOf = ({ confirmation, preview }: BotConfirmationRequired) => ({
  by: confirmation.by,
  expiresAt: preview.expiresAt,
  itemId: confirmation.itemId,
  requestDigest: preview.requestDigest,
});

/** The preview with its proposal and the stored command ID, the one the change's receipt will carry. */
const proposalAnswer = (
  preview: LocalNodeSuccessResult,
  stored: BotConfirmationRequired,
) => {
  const { commandId } = stored.preview.input;
  return {
    ...preview,
    ...(typeof commandId === "string" ? { commandId } : {}),
    proposal: proposalOf(stored),
  };
};

/** What a ship proposal pins: the head, the tree, the texts and the target its preview read. */
const shipPins = (
  preview: Extract<
    LocalNodeSuccessResult,
    { readonly method: "session.git.ship.preview" }
  >,
) => {
  const { base, number } = preview.pullRequest;
  return {
    body: preview.body,
    draft: preview.draft,
    expectedHeadRevision: preview.headRevision,
    expectedTarget: {
      base,
      branch: preview.branch,
      ...(number === undefined ? {} : { pullRequest: number }),
      repository: preview.push.repository,
    },
    expectedTree: preview.tree,
    ...(preview.message === undefined ? {} : { message: preview.message }),
    title: preview.title,
  };
};

/**
 * The parameters a proposal stores: the request with what its preview read
 * pinned, so the person confirms the work the Session saw or nothing. A
 * fork pins its turn; a ship pins the head, the tree, the texts and the
 * target it previewed; a merge pins the head, the branches and the method.
 */
const pinnedParameters = (
  request: PersonProposal,
  preview: LocalNodeSuccessResult,
) => {
  if (preview.method === "session.fork.preview")
    return { ...request.parameters, turnId: preview.turnId };
  if (preview.method === "session.git.ship.preview")
    return { ...request.parameters, ...shipPins(preview) };
  if (preview.method === "pr.merge.preview")
    return {
      ...request.parameters,
      expectedBase: preview.base,
      expectedHead: preview.head,
      expectedHeadRevision: preview.headRevision,
      mergeMethod: preview.mergeMethod,
    };
  return request.parameters;
};

/**
 * Who a Session may propose for: a fork or switch of itself or its own
 * child, a ship of its own worktree, a merge of any pull request, since the
 * person reads and confirms each.
 */
const requireProposable = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: PersonProposal,
) => {
  if (request.method === "pr.merge.preview") return Effect.void;
  if (request.parameters.sessionId === principal.sessionId) return Effect.void;
  return request.method === "session.git.ship.preview"
    ? roleDenied(principal, "ships its own Session's worktree only.")
    : requireOwnChild(services, principal, request.parameters.sessionId);
};

/**
 * A change a Session proposes for its person: the Node previews it as the
 * person, pins what the preview read, and stores it for that person to
 * confirm from the inbox. Nothing runs; the answer is the preview with the
 * proposal that names the item.
 */
const proposeForPerson = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: PersonProposal,
) =>
  requireProposable(services, principal, request).pipe(
    Effect.andThen(services.previewSuccessor(request)),
    Effect.flatMap((preview) =>
      services
        .propose({
          bot: { principalId: sessionActorId(principal), role: "session" },
          operation: request.method,
          parameters: pinnedParameters(request, preview),
        })
        .pipe(Effect.map((stored) => proposalAnswer(preview, stored))),
    ),
  );

/** A board call as the Session, under its own actor. */
const executeOwnBoard = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Parameters<typeof executeSessionBoardRequest>[2],
) =>
  executeSessionBoardRequest(
    services.board,
    { ...principal, actorId: sessionActorId(principal) },
    request,
  );

const isBackgroundRequest = (
  request: SessionControlRequest,
): request is SessionBackgroundRequest =>
  request.method.startsWith("session.background.");

/** A mark names the Session itself; a list, the Session or its own child; a stop, its own child. */
const admitBackground = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionBackgroundRequest,
) => {
  const own = request.parameters.sessionId === principal.sessionId;
  if (request.method === "session.background.mark")
    return own
      ? Effect.void
      : roleDenied(principal, "marks its own background jobs only.");
  if (request.method === "session.background.list" && own) return Effect.void;
  return requireOwnChild(services, principal, request.parameters.sessionId);
};

/**
 * A Session lists its own background jobs and its children's, marks its
 * own, and stops one of a child's; receipts name the Session.
 */
const executeBackground = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionBackgroundRequest,
) => {
  return admitBackground(services, principal, request).pipe(
    Effect.andThen(
      executeSessionBackgroundRequest(
        services.background,
        sessionActorId(principal),
        request,
      ),
    ),
  );
};

/** The triggers the Session arms on itself, as the Session. */
const executeTriggers = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Parameters<typeof executeOwnTriggers>[2],
) =>
  executeOwnTriggers(
    services.triggers,
    {
      actorId: sessionActorId(principal),
      deny: (scope) => roleDenied(principal, scope),
      projectId: principal.projectId,
      sessionId: principal.sessionId,
    },
    request,
  );

/** The Session's own mailbox, leases, browser, board, pull requests, triggers, Project Pages and background jobs (with its children's); none for any other operation. */
const executeOwnResource = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionControlRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> | undefined => {
  if (isSessionMailboxRequest(request))
    return executeOwnMailbox(services, principal, request);
  if (isPortLeaseRequest(request))
    return executePortLease(services, principal, request);
  if (isBrowserRequest(request))
    return executeOwnBrowser(services, principal, request);
  if (isBoardRequest(request))
    return executeOwnBoard(services, principal, request);
  if (isOwnPullRequestRequest(request))
    return executeOwnPullRequests(services, principal, request);
  if (isOwnTriggerRequest(request))
    return executeTriggers(services, principal, request);
  if (isProjectPageRequest(request))
    return executeOwnPages(services, principal, request);
  if (isBackgroundRequest(request))
    return executeBackground(services, principal, request);
  return undefined;
};

/**
 * Runs one operation the role gate admitted, as the Session: its own
 * context, its own leases, its own Project's Sessions, guards and routines, and
 * children in its own Workspace. The gate already checked the role's operations.
 */
export const executeSessionPrincipalRequest = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionControlRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> => {
  if (request.method === "session.list")
    return listProjectSessions(services, principal, request);
  if (request.method === "context.show") return showContext(principal);
  if (request.method === "session.tools.show")
    return showOwnTools(services, principal, request.parameters);
  const own = executeOwnResource(services, principal, request);
  if (own !== undefined) return own;
  if (request.method === "inbox.post")
    return services.postToInbox(
      { actorId: sessionActorId(principal), sessionId: principal.sessionId },
      request.parameters,
    );
  if (isSecretRequest(request))
    return executeOwnSecret(services, principal, request);
  const ownProject = readOwnProject(services, principal, request);
  if (ownProject !== undefined) return ownProject;
  if (request.method === "session.create")
    return createChild(services, principal, request);
  if (isPersonProposal(request))
    return proposeForPerson(services, principal, request);
  if (isChildDriveRequest(request))
    return driveChild(services, principal, request);
  return readOrSuperviseChild(services, principal, request);
};
