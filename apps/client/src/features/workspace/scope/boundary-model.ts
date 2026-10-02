import {
  type WorkspaceScope,
  WorkspaceScopeError,
} from "@maiaos/client-core/workspace-scope";

/**
 * `empty`: the Node answered that it has no active Workspace context, as on
 * first run; the client offers Get started instead of an error. It says
 * nothing about Workspaces or Projects the Node may hold.
 */
export type WorkspaceScopeBoundaryState =
  | { readonly detail?: string; readonly kind: "error" }
  | { readonly kind: "empty" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly scope: WorkspaceScope }
  | { readonly kind: "unavailable" };

export const isCurrentWorkspaceScopeLoad = (
  currentGeneration: number,
  expectedGeneration: number,
): boolean => currentGeneration === expectedGeneration;

export const workspaceScopeErrorBody =
  "The authoritative Workspace context could not be loaded. Voice remains stopped so it cannot use stale or invented scope.";

// Keys mirror the bounded public WorkspaceScopeError reasons.
/* eslint-disable @typescript-eslint/naming-convention */
const failureHints = {
  bounds_exceeded: "The Workspace context exceeded supported limits.",
  cancelled: "The Workspace context request was cancelled. Try again.",
  offline:
    "Maia Node could not provide Workspace context. Check Node availability, then try again.",
  outcome_unknown:
    "The Workspace context outcome is unknown. Try again to refresh it.",
  protocol_rejected:
    "The Workspace context response was rejected. Check client and Node compatibility.",
  stale:
    "The Workspace context changed. Try again to load the current context.",
  timed_out:
    "The Workspace context request timed out. Check Node availability, then try again.",
} as const;
/* eslint-enable @typescript-eslint/naming-convention */

export const projectWorkspaceScopeFailure = (
  error: unknown,
): WorkspaceScopeBoundaryState => {
  if (!(error instanceof WorkspaceScopeError)) return { kind: "error" };
  if (error.reason === "unavailable") return { kind: "unavailable" };
  if (error.reason === "empty") return { kind: "empty" };
  const hint = Object.hasOwn(failureHints, error.reason)
    ? failureHints[error.reason]
    : undefined;
  const operation = [
    "workspace.context.show",
    "workspace.scope.active",
    "workspace.select",
  ].includes(error.operation)
    ? error.operation
    : undefined;
  return hint === undefined
    ? { kind: "error" }
    : {
        detail: `${hint} (${error.reason}${operation === undefined ? "" : `; ${operation}`})`,
        kind: "error",
      };
};
