import {
  type LocalNodeSuccessResult,
  type ProjectGuardShowResult,
  SESSION_ROLE_DENIED_ERROR_CODE,
  type SessionCreateResult,
  type SessionSearchParameters,
  type SessionSearchResult,
  type TurnShowResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { ApprovalService } from "../../approval/index.js";
import type { BoardStore } from "../../board/index.js";
import type { BrowserService } from "../../browser/index.js";
import type { GithubRequestServices } from "../../github/index.js";
import type { GoalDatabaseOperations, GoalSteer } from "../../goal/index.js";
import type { InboxService } from "../../inbox/index.js";
import type { PortLeaseService } from "../../port-lease/index.js";
import type { ProjectKnowledgeSearchResult } from "../../project-knowledge/index.js";
import type { ProjectPageDatabaseOperations } from "../../project-page/index.js";
import type { RoutineRequest, RoutineResult } from "../../routine/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { SessionControlRequest } from "../../runtime/node-api/request/index.js";
import type { SecretRecords, SecretUseService } from "../../secret/index.js";
import type { SecretStoreService } from "../../secret-store/index.js";
import type {
  NotifyMessageRecipient,
  SessionCreator,
  SessionListServices,
} from "../../session/application/index.js";
import type { SessionBackgroundServices } from "../../session/background/index.js";
import type {
  SessionMailboxDatabaseOperations,
  SessionToolSelection,
} from "../../session/index.js";
import type { SessionPrincipal } from "../../session-credential/index.js";
import type {
  SessionLineage,
  SessionSubtree,
} from "../../session-guard/index.js";
import type { SessionTriggerServices } from "../session-triggers/index.js";

export type ChildCreateRequest = Extract<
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

export type PersonProposal = Extract<
  SessionControlRequest,
  {
    readonly method:
      | "pr.merge.preview"
      | "session.fork.preview"
      | "session.git.ship.preview"
      | "session.switch.preview";
  }
>;

export type RoutineReadRequest = Extract<
  RoutineRequest,
  { readonly method: "routine.list" | "routine.runs" | "routine.show" }
>;

/** Receipts name the Session that acted, never the operator. */
export const sessionActorId = (principal: SessionPrincipal): string =>
  `actor_${principal.sessionId}`;

export const roleDenied = (principal: SessionPrincipal, message: string) =>
  Effect.fail(
    makeNodeRuntimeError(
      SESSION_ROLE_DENIED_ERROR_CODE,
      `The ${principal.role} role of this Session credential ${message}`,
    ),
  );
