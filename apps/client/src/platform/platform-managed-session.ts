import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import type { Context } from "effect";

import type {
  ManagedSessionReads,
  ManagedTurnService,
} from "../features/voice/managed-turn";

export const createPlatformManagedTurnService = (
  _scope: WorkspaceScope,
): Context.Service.Shape<typeof ManagedTurnService> | undefined => undefined;

export const createPlatformManagedSessionReads = (
  _scope: WorkspaceScope,
): ManagedSessionReads | undefined => undefined;
