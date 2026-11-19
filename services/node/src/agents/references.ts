import type { DatabaseSync } from "node:sqlite";

import type { AgentSpec } from "@maiaos/protocol";
import { Schema } from "effect";

import { requireBindableAccount } from "../connection/index.js";
import { isVendorExecutor } from "../harness/registry/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import { readAgent } from "./record/index.js";

const invalid = (message: string) =>
  makeNodeRuntimeError("configuration_invalid", message);
const conflict = (message: string) =>
  makeNodeRuntimeError("storage_conflict", message);

export const requireProject = (
  database: DatabaseSync,
  projectId: string,
): void => {
  if (
    database
      .prepare("SELECT 1 FROM projects WHERE project_id = ?")
      .get(projectId) === undefined
  )
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Project was not found.",
    );
};

/** A route names a Connection that a Session of its harness could bind. */
const requireRoute = (database: DatabaseSync, route: AgentSpec): void => {
  const { connectionId, harness, model } = route;
  if (connectionId === undefined) return;
  if (!isVendorExecutor(harness))
    throw invalid(
      "Maia agent and Pi choose their provider through the Node; remove the Connection.",
    );
  requireBindableAccount(database, {
    connectionId,
    executor: harness,
    ...(model === undefined ? {} : { model }),
  });
};

/** Whether following managers from `from` reaches `target`; a visited Agent ends the walk. */
const reaches = (
  database: DatabaseSync,
  step: { readonly from: string; readonly target: string },
  visited: ReadonlySet<string> = new Set(),
): boolean => {
  if (step.from === step.target) return true;
  if (visited.has(step.from)) return false;
  const next = readAgent(database, step.from).spec.managerAgentId;
  return (
    next !== undefined &&
    reaches(
      database,
      { from: next, target: step.target },
      new Set(visited).add(step.from),
    )
  );
};

const requireManager = (
  database: DatabaseSync,
  input: {
    readonly agentId: string;
    readonly managerAgentId: string;
    readonly projectId: string;
  },
): void => {
  const manager = readAgent(database, input.managerAgentId);
  if (manager.projectId !== input.projectId)
    throw invalid("The manager Agent belongs to another Project.");
  if (manager.state !== "active")
    throw conflict("The manager Agent is disabled.");
  if (reaches(database, { from: input.managerAgentId, target: input.agentId }))
    throw invalid(
      "An Agent cannot manage itself, directly or through its managers.",
    );
};

const homeSessionRowSchema = Schema.Struct({ projectId: Schema.String });

const requireHomeSession = (
  database: DatabaseSync,
  input: { readonly projectId: string; readonly sessionId: string },
): void => {
  const row = database
    .prepare(
      `SELECT workspaces.project_id AS projectId FROM sessions
       JOIN workspaces USING (workspace_id) WHERE sessions.session_id = ?`,
    )
    .get(input.sessionId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The home Session was not found.",
    );
  if (
    Schema.decodeUnknownSync(homeSessionRowSchema)(row).projectId !==
    input.projectId
  )
    throw invalid("The home Session belongs to another Project.");
};

/**
 * What a spec points at must exist now: its Connection, its manager and its
 * home Session. The accountable actor is the one who confirms the change; the
 * Node knows no other actor to hold accountable.
 */
export const requireAgentReferences = (
  database: DatabaseSync,
  input: {
    readonly actorId: string;
    readonly agentId: string;
    readonly projectId: string;
    readonly spec: AgentSpec;
  },
): void => {
  const { actorId, agentId, projectId, spec } = input;
  if (spec.accountableActorId !== actorId)
    throw invalid("The accountable actor must be the actor making the change.");
  requireRoute(database, spec);
  if (spec.managerAgentId !== undefined)
    requireManager(database, {
      agentId,
      managerAgentId: spec.managerAgentId,
      projectId,
    });
  if (spec.homeSessionId !== undefined)
    requireHomeSession(database, { projectId, sessionId: spec.homeSessionId });
};
