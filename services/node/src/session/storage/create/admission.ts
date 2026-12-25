import type { SessionCreateParameters, SessionRole } from "@maiaos/protocol";

import { PERSON_ACTOR_ID } from "../../../goal/index.js";
import {
  createsWritingSession,
  guardAdmitsChildOf,
  MANAGER_OWNER_LABEL,
  readSessionLineage,
  requireChildAdmission,
  requireLiveParent,
  type SessionLineage,
} from "../../../session-guard/index.js";
import {
  capsAdmitChildAt,
  requireSessionChildCaps,
} from "../../spawn-caps/index.js";

import type {
  CreateDatabase,
  CreateSessionInput,
  Creation,
} from "./request.js";

/**
 * A child a Session's credential creates passes the spawn caps (D-338) and
 * its parent's Session guard (D-151) inside the create transaction, so the
 * lower limit wins; the caps name a refusal first when both trip. A child
 * that names no role takes its parent's while both depth limits admit a
 * child of its own, and is a worker at either limit (D-480).
 */
const admitChild = (
  database: CreateDatabase,
  parameters: SessionCreateParameters,
  parentSessionId: string,
): SessionLineage => {
  requireLiveParent(database, parentSessionId, parameters.workspaceId);
  const spawnDepth = requireSessionChildCaps(database, parentSessionId);
  const lineage = requireChildAdmission(database, {
    parentSessionId,
    role: parameters.role ?? readSessionLineage(database, parentSessionId).role,
    workspaceId: parameters.workspaceId,
    writes: createsWritingSession(parameters),
  });
  return parameters.role !== undefined ||
    (capsAdmitChildAt(database, spawnDepth) &&
      guardAdmitsChildOf(database, { ...lineage, parentSessionId }))
    ? lineage
    : { ...lineage, role: "worker" };
};

/** An operator's Session starts a lineage at depth 1. */
export const admitLineage = (
  database: CreateDatabase,
  input: Pick<CreateSessionInput, "parameters" | "parentSessionId">,
): SessionLineage =>
  input.parentSessionId === undefined
    ? { depth: 1, role: input.parameters.role ?? "worker" }
    : admitChild(database, input.parameters, input.parentSessionId);

/**
 * The role a top-level create that names none takes (D-480): a person's
 * sandboxed Session is an orchestrator; a host-authority Session, a spawn, a
 * routine and every other actor's create stay workers, so a host-authority
 * parent still spawns children on other Nodes (D-346). The coordinator and a
 * bot's confirmed proposal name `worker` before they reach the Node's create.
 */
const impliedTopLevelRole = (
  input: Pick<CreateSessionInput, "actorId" | "delegation" | "parentSessionId">,
  parameters: SessionCreateParameters,
): SessionRole | undefined =>
  input.actorId === PERSON_ACTOR_ID &&
  input.delegation === undefined &&
  input.parentSessionId === undefined &&
  parameters.hostAuthority !== true
    ? "orchestrator"
    : undefined;

/**
 * Whether a create claims a manager slot (D-201): a top-level orchestrator
 * that names the role, or one that takes it by the Node's default and has an
 * `owner` label (D-480). The application checks it before it makes a
 * checkout; the create transaction decides.
 */
export const claimsManagerSlot = (
  input: Pick<
    CreateSessionInput,
    "actorId" | "delegation" | "parameters" | "parentSessionId"
  >,
): boolean => {
  const { parameters, parentSessionId } = input;
  if (parentSessionId !== undefined) return false;
  if (parameters.role !== undefined) return parameters.role === "orchestrator";
  return (
    impliedTopLevelRole(input, parameters) === "orchestrator" &&
    parameters.labels?.[MANAGER_OWNER_LABEL] !== undefined
  );
};

/**
 * The create with the Node's defaults (D-480): the implied top-level role,
 * and parent wakes on for an orchestrator unless the caller turned them off.
 * It admits the lineage first, so a tripped guard names its limit before
 * account selection can fail. The request digest stays the caller's, so a
 * retry replays its receipt.
 */
export const withCreateDefaults = (
  database: CreateDatabase,
  { input, parameters: requested, recordedAt }: Creation,
) => {
  const role = requested.role ?? impliedTopLevelRole(input, requested);
  const parameters = { ...requested, ...(role === undefined ? {} : { role }) };
  const lineage = admitLineage(database, { ...input, parameters });
  return {
    ...input,
    impliedRole: requested.role === undefined,
    parameters: {
      ...parameters,
      wakeOnChildSettle:
        parameters.wakeOnChildSettle ?? lineage.role === "orchestrator",
    },
    recordedAt,
  };
};
