import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import type { Context } from "effect";

import type { ManagedTurnService } from "../features/voice/managed-turn-controller";

export const createPlatformManagedTurnService = (
  _scope: WorkspaceScope,
): Context.Service.Shape<typeof ManagedTurnService> | undefined => undefined;

import type { ManagedSessionReads } from "../features/voice/managed-session-selection";

export const createPlatformManagedSessionReads = (
  _scope: WorkspaceScope,
): ManagedSessionReads | undefined => undefined;
