export const TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION = 1;
export const TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_METHOD =
  "team-workspace.bootstrap.preview";
export const TEAM_WORKSPACE_BOOTSTRAP_APPLY_METHOD =
  "team-workspace.bootstrap.apply";
export const TEAM_WORKSPACE_BOOTSTRAP_TARGET_TYPE = "control-node-bootstrap";
export const TEAM_WORKSPACE_BOOTSTRAP_AUTHORITY_SOURCE =
  "local-os-profile-owner";
export const TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_TTL_MILLISECONDS = 120_000;
export const MAX_TEAM_WORKSPACE_BOOTSTRAP_NAME_BYTES = 160;

export const TEAM_WORKSPACE_BOOTSTRAP_ERROR_CODES = [
  "bootstrap_already_completed",
  "bootstrap_authority_unavailable",
  "bootstrap_binding_mismatch",
  "bootstrap_channel_invalid",
  "bootstrap_confirmation_required",
  "bootstrap_integrity_failed",
  "bootstrap_preview_expired",
  "idempotency_conflict",
  "revision_conflict",
] as const;
