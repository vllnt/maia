import {
  ADOPTION_REFUSED_ERROR_CODE,
  type DiscoveredSession,
} from "@maiaos/protocol";
import { Effect, type FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type ClaudeSessionStore,
  type CodexThreadStore,
  readLiveClaudeSessions,
  readT3Snapshot,
  type T3Snapshot,
} from "../sources/index.js";
import type { DiscoveryDatabaseOperations } from "../storage/index.js";

import { claudeCandidate, codexCandidate } from "./candidates.js";

/** The stores and storage one discovery request reads. */
export type DiscoveryServices = {
  readonly claude: ClaudeSessionStore;
  /** Unset when the Node knows no home directory for Claude Code. */
  readonly claudeConfigRoot?: string;
  readonly codex: CodexThreadStore;
  readonly database: DiscoveryDatabaseOperations;
  readonly fileSystem: FileSystem.FileSystem;
  /** Tool3's base directory (`~/.t3`), when the Node knows a home. */
  readonly t3Home?: string;
};

export type NativeExecutor = DiscoveredSession["executor"];

/** One native session as adoption sees it, read fresh from its vendor. */
export type NativeSession = {
  readonly cwd: string;
  readonly lastActivity: number;
  readonly liveness: DiscoveredSession["liveness"];
  readonly livenessEvidence: DiscoveredSession["livenessEvidence"];
};

export const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError(ADOPTION_REFUSED_ERROR_CODE, message);

/** T3's view, or nothing when T3 is absent or its schema is not the pinned one. */
const optionalT3 = (
  services: DiscoveryServices,
): Effect.Effect<T3Snapshot | undefined> =>
  services.t3Home === undefined
    ? Effect.undefined
    : readT3Snapshot(services.t3Home).pipe(
        Effect.map((snapshot): T3Snapshot | undefined => snapshot),
        Effect.catch(() => Effect.undefined),
      );

const t3Running = (
  snapshot: T3Snapshot | undefined,
  lookup: Pick<NativeLookup, "executor" | "nativeId">,
): boolean =>
  snapshot?.threads.some(
    (thread) =>
      thread.running &&
      thread.executor === lookup.executor &&
      thread.nativeId === lookup.nativeId,
  ) ?? false;

const claudeSession = Effect.fn("Discovery.claudeSession")(function* (
  services: DiscoveryServices,
  nativeId: string,
  now: number,
) {
  const info = yield* services.claude.info(nativeId);
  if (info === undefined) return;
  const live =
    services.claudeConfigRoot === undefined
      ? new Set<string>()
      : yield* readLiveClaudeSessions(
          services.fileSystem,
          services.claudeConfigRoot,
        );
  return claudeCandidate(info, {
    includeContent: false,
    live,
    now,
    sources: ["claude"],
  });
});

const codexSession = Effect.fn("Discovery.codexSession")(function* (
  services: DiscoveryServices,
  nativeId: string,
  now: number,
) {
  const thread = yield* services.codex.show(nativeId);
  return thread === undefined
    ? undefined
    : codexCandidate(thread, {
        includeContent: false,
        now,
        sources: ["codex"],
      });
});

/** One native session to look up at one moment. */
export type NativeLookup = {
  readonly executor: NativeExecutor;
  readonly nativeId: string;
  readonly now: number;
};

/**
 * Reads one native session and its liveness now: Claude's pid records,
 * Codex's own status, and whether T3 runs it. Worker, sidechain and Maia
 * sessions read as absent.
 */
export const readNativeSession = Effect.fn("Discovery.readNativeSession")(
  function* (
    services: DiscoveryServices,
    lookup: NativeLookup,
  ): Effect.fn.Return<NativeSession | undefined, NodeRuntimeError> {
    const candidate =
      lookup.executor === "claude-code"
        ? yield* claudeSession(services, lookup.nativeId, lookup.now)
        : yield* codexSession(services, lookup.nativeId, lookup.now);
    if (candidate === undefined) return undefined;
    const snapshot = yield* optionalT3(services);
    return {
      cwd: candidate.cwd,
      lastActivity: candidate.lastActivity,
      ...(t3Running(snapshot, lookup) && candidate.liveness !== "live"
        ? { liveness: "live" as const, livenessEvidence: "t3-running" as const }
        : {
            liveness: candidate.liveness,
            livenessEvidence: candidate.livenessEvidence,
          }),
    };
  },
);

/**
 * Adoption needs evidence that nothing else runs the session. Codex keeps
 * none Maia can read, so a person attests it; recent activity always waits.
 */
export const requireEnded = (
  session: NativeSession,
  attestEnded: boolean,
): Effect.Effect<void, NodeRuntimeError> => {
  if (session.liveness === "live")
    return Effect.fail(
      refused(
        `The session is running (${session.livenessEvidence}); end it in the app that runs it, then preview again.`,
      ),
    );
  if (session.livenessEvidence === "recent-activity")
    return Effect.fail(
      refused(
        "The session was active in the last two minutes; wait until it is idle, then preview again.",
      ),
    );
  return session.liveness === "unknown" && !attestEnded
    ? Effect.fail(
        refused(
          "Maia cannot see whether another Codex client has this thread open. Close it there, then preview again with attestEnded (CLI: --attest-ended).",
        ),
      )
    : Effect.void;
};
