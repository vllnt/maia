import type { AgentPermissionDatabaseOperations } from "../../../agent/index.js";
import type { AgentsDatabaseOperations } from "../../../agents/index.js";
import type { ConnectionDatabaseOperations } from "../../../connection/index.js";
import type { ClaimDatabaseOperations } from "../../../discovery/claim/index.js";
import type { DriftDatabaseOperations } from "../../../drift/index.js";
import type { EditorDatabaseOperations } from "../../../editor/index.js";
import type { EventPrunerStore } from "../../../events/index.js";
import type {
  ExecutionDatabaseOperations,
  PlacementDatabaseOperations,
} from "../../../execution/storage/index.js";
import type { GithubDatabaseOperations } from "../../../github/index.js";
import type { GoalDatabaseOperations } from "../../../goal/index.js";
import type { HoldDatabaseOperations } from "../../../hold/index.js";
import type { InteractionDatabaseOperations } from "../../../interaction/index.js";
import type { McpServersDatabaseOperations } from "../../../mcp-servers/index.js";
import type { NodeUpdateDatabaseOperations } from "../../../node-update/index.js";
import type { PairingDatabaseOperations } from "../../../pairing/index.js";
import type { PrincipalDatabaseOperations } from "../../../principal/index.js";
import type { ProjectInstructionsDatabaseOperations } from "../../../project-instructions/index.js";
import type { ProjectKnowledgeDatabaseOperations } from "../../../project-knowledge/index.js";
import type { ProjectLinksDatabaseOperations } from "../../../project-links/index.js";
import type { ProjectPageDatabaseOperations } from "../../../project-page/index.js";
import type { ProjectWorkspaceDatabaseOperations } from "../../../project-workspace/storage/index.js";
import type { ReachDatabaseOperations } from "../../../reach/index.js";
import type { RoutineDatabaseOperations } from "../../../routine/index.js";
import type { SessionBackgroundDatabaseOperations } from "../../../session/background/index.js";
import type { ChildWakeDatabaseOperations } from "../../../session/parent-wake/storage/index.js";
import type { PreviewProofs } from "../../../session/preview-proof/index.js";
import type { SpawnCapsDatabaseOperations } from "../../../session/spawn-caps/index.js";
import type {
  SessionLifecycleDatabaseOperations,
  SessionTriageDatabaseOperations,
  ToolSelectionDatabaseOperations,
} from "../../../session/storage/index.js";
import type { SessionMailboxDatabaseOperations } from "../../../session/storage/mailbox/index.js";
import type { SessionStreamDatabaseOperations } from "../../../session/stream/index.js";
import type { SupervisionDatabaseOperations } from "../../../session/supervision/index.js";
import type { SessionCredentialDatabaseOperations } from "../../../session-credential/index.js";
import type { ProjectGuardDatabaseOperations } from "../../../session-guard/index.js";
import type { ShipDatabaseOperations } from "../../../ship/storage/index.js";
import type { SkillsSyncDatabaseOperations } from "../../../skills-sync/index.js";
import type { TeamWorkspaceDatabaseOperations } from "../../../team-workspace/index.js";
import type { TriggerDatabaseOperations } from "../../../trigger/index.js";
import type { WebhooksDatabaseOperations } from "../../../webhooks/index.js";

import type { NodeCoreOperations } from "./core-operations.js";
import type { NodeSessionOperations } from "./session-operations.js";
import type { NodeTerminalOperations } from "./terminal-operations.js";

/** The proofs of the confirmation previews (a Session switch or fork, a turn steer); the Node makes one set, so each Node verifies its own. */
type PreviewProofOperations = { readonly previewProofs: PreviewProofs };

export type NodeDatabaseOperations = AgentsDatabaseOperations &
  DriftDatabaseOperations &
  GithubDatabaseOperations &
  GoalDatabaseOperations &
  ShipDatabaseOperations &
  ProjectKnowledgeDatabaseOperations &
  ProjectPageDatabaseOperations &
  PairingDatabaseOperations &
  PrincipalDatabaseOperations &
  NodeUpdateDatabaseOperations &
  ReachDatabaseOperations &
  SkillsSyncDatabaseOperations &
  WebhooksDatabaseOperations &
  McpServersDatabaseOperations &
  ProjectLinksDatabaseOperations &
  EditorDatabaseOperations &
  ToolSelectionDatabaseOperations &
  ConnectionDatabaseOperations &
  SessionLifecycleDatabaseOperations &
  SessionTriageDatabaseOperations &
  ExecutionDatabaseOperations &
  HoldDatabaseOperations &
  InteractionDatabaseOperations &
  PlacementDatabaseOperations &
  ProjectInstructionsDatabaseOperations &
  SpawnCapsDatabaseOperations &
  SessionBackgroundDatabaseOperations &
  SupervisionDatabaseOperations &
  ChildWakeDatabaseOperations &
  TriggerDatabaseOperations &
  ProjectWorkspaceDatabaseOperations &
  ProjectGuardDatabaseOperations &
  RoutineDatabaseOperations &
  EventPrunerStore &
  SessionCredentialDatabaseOperations &
  AgentPermissionDatabaseOperations &
  SessionMailboxDatabaseOperations &
  SessionStreamDatabaseOperations &
  TeamWorkspaceDatabaseOperations &
  NodeSessionOperations &
  NodeTerminalOperations &
  NodeCoreOperations &
  ClaimDatabaseOperations &
  PreviewProofOperations;
