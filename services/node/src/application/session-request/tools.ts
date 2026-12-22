import {
  EXECUTOR_IDS,
  type LocalNodeSuccessResult,
  SESSION_TOOL_GROUP_IDS,
  type SessionToolGroup,
  type SessionToolsShowParameters,
  type SessionToolsShowResult,
  showSessionTools,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { SessionControlRequest } from "../../runtime/node-api/request/index.js";
import { requireNamedCustody } from "../../secret/index.js";
import type { SessionToolSelection } from "../../session/index.js";
import type { SessionPrincipal } from "../../session-credential/index.js";
import { isManagerLineage } from "../../session-guard/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";

import {
  roleDenied,
  sessionActorId,
  type SessionPrincipalServices,
} from "./services.js";

type SessionSecretRequest = Extract<
  SessionControlRequest,
  {
    readonly method: "secret.http" | "secret.reference" | "secret.request";
  }
>;

export const isSecretRequest = (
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
export const executeOwnSecret = (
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
export const showOwnTools = (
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
