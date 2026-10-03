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
  | {
      /** The reason and operation, kept for the copied error text. */
      readonly code?: string;
      readonly detail?: string;
      readonly kind: "error";
    }
  | { readonly kind: "empty" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly scope: WorkspaceScope }
  | { readonly kind: "unavailable" };

export const isCurrentWorkspaceScopeLoad = (
  currentGeneration: number,
  expectedGeneration: number,
): boolean => currentGeneration === expectedGeneration;

// Keys mirror the bounded public WorkspaceScopeError reasons.
/* eslint-disable @typescript-eslint/naming-convention */
const failureHints = {
  bounds_exceeded: "This Workspace is too large for voice.",
  cancelled: "Cancelled. Try again.",
  offline: "Can’t reach Maia.",
  outcome_unknown: "Not sure it loaded. Try again.",
  protocol_rejected: "This app and Maia don’t match. Update Maia.",
  stale: "Your Workspace changed. Try again.",
  timed_out: "Maia took too long to answer.",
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
        detail: hint,
        ...(operation === undefined
          ? {}
          : { code: `${error.reason}; ${operation}` }),
        kind: "error",
      };
};
