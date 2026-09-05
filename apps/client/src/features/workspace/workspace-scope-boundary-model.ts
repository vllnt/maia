import {
  type WorkspaceScope,
  WorkspaceScopeError,
} from "@maiaos/client-core/workspace-scope";

export type WorkspaceScopeBoundaryState =
  | { readonly kind: "error" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly scope: WorkspaceScope }
  | { readonly kind: "unavailable" };

export const isCurrentWorkspaceScopeLoad = (
  currentGeneration: number,
  expectedGeneration: number,
): boolean => currentGeneration === expectedGeneration;

export const projectWorkspaceScopeFailure = (
  error: unknown,
): WorkspaceScopeBoundaryState =>
  error instanceof WorkspaceScopeError && error.reason === "unavailable"
    ? { kind: "unavailable" }
    : { kind: "error" };
