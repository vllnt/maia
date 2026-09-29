export type {
  Workspace,
  WorkspaceContext,
  WorkspaceScope,
  WorkspaceScopeAuthority,
  WorkspaceScopeErrorReason,
  WorkspaceScopeOperation,
  WorkspaceScopeService,
  WorkspaceSelectParameters,
  WorkspaceSystemPromptInput,
} from "./workspace-scope.js";
export {
  makeWorkspaceScopeService,
  MAX_WORKSPACE_SCOPE_KEY_BYTES,
  unavailableWorkspaceScopeService,
  WORKSPACE_SCOPE_SCHEMA_VERSION,
  WorkspaceScopeError,
} from "./workspace-scope.js";
