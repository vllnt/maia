import { Effect } from "effect";

import type {
  LiveTerminalControllerLease,
  LiveTerminalSession,
  TerminalClientService,
} from "../../client/index.ts";
import type { TerminalSessionViewEvent } from "../machine.ts";
import type { TerminalSessionRecoveryReason } from "../recovery.ts";
import {
  createTerminalSessionResources,
  type TerminalSessionResources,
} from "../resources.ts";
import type { RunTerminalEffect } from "../use-connection.ts";

export const capability = {
  assumption: "cooperative_unsandboxed_local_user_code_may_include_automation",
  hardContainment: false,
  limits: {
    cpuTime: "unavailable",
    memory: "unavailable",
    processCount: "unavailable",
    survivorCleanup: "unavailable",
    wallTime: "cooperative",
  },
  measurementSources: {
    host: "process_host",
    knownMembers: "darwin_descendant_snapshot",
  },
  releaseQualified: false,
  revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1",
  sourceCandidate: true,
  tier: "local_user_interactive_terminal",
} as const;

export const lease: LiveTerminalControllerLease = {
  capability,
  epoch: "1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  id: "controller_01",
  revision: "1",
  state: "active",
  terminalGeneration: 1,
  terminalId: "terminal_01",
};

export const session: LiveTerminalSession = {
  capability,
  chunkHead: "0",
  cleanup: { semantic: "known_identity_members", state: "pending" },
  createdAt: "2026-08-11T22:00:00.000Z",
  eventHead: "1",
  generation: 1,
  id: "terminal_01",
  mutationHead: "1",
  projectId: "project_01",
  revision: "41",
  schemaVersion: "maia.terminal-session/v1alpha1",
  state: "running",
  updatedAt: "2026-08-11T22:00:00.000Z",
  viewport: { columns: 120, rows: 40 },
  workspaceId: "workspace_01",
  workspaceRevision: "1",
};

/** Resources of a connected session that holds an active controller lease. */
export const controlledResources = (): TerminalSessionResources => {
  const resources = createTerminalSessionResources();
  resources.abort = new AbortController();
  resources.controller = lease;
  resources.session = session;
  resources.terminalRevision = session.revision;
  return resources;
};

/**
 * Runs each terminal program in the calling test's own context, so its
 * TestClock drives deadlines and sleeps.
 */
export const contextRunner: Effect.Effect<RunTerminalEffect> = Effect.map(
  Effect.context(),
  (context) => (effect, options) => {
    Effect.runCallbackWith(context)(effect, {
      onExit: (exit) => {
        options.onExit?.(exit);
      },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  },
);

/** A session input that records every view event, detail and recovery. */
export const recordingSession = (input: {
  readonly resources: TerminalSessionResources;
  readonly run: RunTerminalEffect;
  readonly service: TerminalClientService;
}) => {
  const details: string[] = [];
  const events: TerminalSessionViewEvent["type"][] = [];
  const recoveries: TerminalSessionRecoveryReason[] = [];
  return {
    details,
    events,
    input: {
      onRecoveryRequired: (reason: TerminalSessionRecoveryReason) => {
        recoveries.push(reason);
      },
      resources: { current: input.resources },
      run: input.run,
      send: (event: TerminalSessionViewEvent) => {
        events.push(event.type);
      },
      service: input.service,
      setDetail: (detail: string) => {
        details.push(detail);
      },
    },
    recoveries,
  };
};
