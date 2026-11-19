import {
  ADOPTION_REFUSED_ERROR_CODE,
  type DiscoveredSession,
  EXECUTOR_IDS,
} from "@maiaos/protocol";
import { Effect, type FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { HostAuthoritySetting } from "../../session/host-authority/index.js";
import {
  type ClaudeSessionStore,
  type CodexThreadStore,
  readLiveClaudeSessions,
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
  /** The Node's host-authority switch, read at start; absent reads as disabled. */
  readonly hostAuthority?: HostAuthoritySetting;
  /** The config folder a host-authority Claude launches with: the user's own, never the Node's override. */
  readonly hostClaudeConfigRoot?: string;
  /** The process table root; unset reads `/proc`. Tests point it at a fixture. */
  readonly processRoot?: string;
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

const claudeSession = Effect.fn("Discovery.claudeSession")(function* (
  services: DiscoveryServices,
  nativeId: string,
  now: number,
) {
  const info = yield* services.claude.info(nativeId);
  if (info === undefined) return;
  const liveness =
    services.claudeConfigRoot === undefined
      ? undefined
      : yield* readLiveClaudeSessions(
          services.fileSystem,
          services.claudeConfigRoot,
        );
  return claudeCandidate(info, {
    includeContent: false,
    ...(liveness === undefined ? {} : { liveness }),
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
 * Reads one native session and its liveness now: Claude's pid records and
 * Codex's own status. Worker, sidechain and Maia sessions read as absent.
 */
export const readNativeSession = Effect.fn("Discovery.readNativeSession")(
  function* (
    services: DiscoveryServices,
    lookup: NativeLookup,
  ): Effect.fn.Return<NativeSession | undefined, NodeRuntimeError> {
    const candidate =
      lookup.executor === EXECUTOR_IDS.claudeCode
        ? yield* claudeSession(services, lookup.nativeId, lookup.now)
        : yield* codexSession(services, lookup.nativeId, lookup.now);
    if (candidate === undefined) return undefined;
    return {
      cwd: candidate.cwd,
      lastActivity: candidate.lastActivity,
      liveness: candidate.liveness,
      livenessEvidence: candidate.livenessEvidence,
    };
  },
);

/**
 * Adoption needs evidence that nothing else runs the session. Without it (a
 * Codex thread, unreadable Claude records) a person attests it; recent
 * activity always waits.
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
          "Maia has no evidence that no other client runs this session (Codex keeps none; unreadable Claude records give none). Close it there, then preview again with attestEnded (CLI: --attest-ended).",
        ),
      )
    : Effect.void;
};
