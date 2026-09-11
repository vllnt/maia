import type {
  ManagedPiWorkerCommand,
  ManagedPiWorkerEvent,
} from "@maiaos/agent/managed-worker/protocol";
import { DateTime, Effect } from "effect";

import type {
  ManagedPiWorkerRequest,
  ManagedPiWorkerSession,
} from "../../harness/pi-managed/session-launch.js";
import type {
  ProviderCredentialLease,
  ProviderCredentialLeaseAuthority,
} from "../../provider/lease-authority.js";

const requestWith = (
  events: readonly ManagedPiWorkerEvent[],
): ManagedPiWorkerRequest => {
  let index = 0;
  return {
    close: Effect.void,
    next: Effect.sync(() => {
      const event = events[index++];
      if (event === undefined) throw new Error("Unexpected worker event read");
      return event;
    }),
  };
};

const respond = (command: ManagedPiWorkerCommand) => {
  if (command.type === "initialize")
    return requestWith([
      {
        protocolVersion: 1,
        requestId: command.requestId,
        type: "initialized",
        workerSessionId: "worker_voice_fixture",
      },
    ]);
  if (command.type === "prompt")
    return requestWith([
      {
        requestId: command.requestId,
        turnId: command.turnId,
        type: "turn.started",
      },
      {
        requestId: command.requestId,
        responseText: "Managed voice completed.",
        turnId: command.turnId,
        type: "turn.completed",
      },
    ]);
  throw new Error("Unexpected worker command");
};

// The fixture replaces the process boundary; the scheduler owns dispatch.
export const voiceTestWorker = (
  commands: ManagedPiWorkerCommand[],
): ManagedPiWorkerSession => ({
  cleanup: Effect.succeed({
    proof: "cooperative_group_complete",
    state: "clean",
  }),
  failure: Effect.never,
  openRequest: (command) =>
    Effect.sync(() => {
      commands.push(command);
      return respond(command);
    }),
  process: {} as ManagedPiWorkerSession["process"],
});

const makeLease = (now: DateTime.Utc): ProviderCredentialLease => ({
  acquiredAt: DateTime.formatIso(now),
  credentialId: "credential_fixture",
  expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
  fencingEpoch: 1,
  leaseId: "lease_fixture",
  model: "openai-codex/gpt-5.5",
  operationDigest: `sha256:${"a".repeat(64)}`,
  operationId: "lease_acquire_fixture",
  ownerKind: "pi-managed-session",
  poolId: "pool_default",
  providerId: "openai-codex",
  reason: JSON.parse("null") as null,
  revision: 1,
  sessionId: "session_fixture",
  state: "active",
  updatedAt: DateTime.formatIso(now),
});

export const voiceTestLeases = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const lease = makeLease(now);
  return {
    acquire: (input) =>
      Effect.succeed({ ...lease, sessionId: input.sessionId }),
    activeCredentialIds: () => Effect.succeed(new Set<string>()),
    hydrate: () =>
      Effect.succeed({
        access: "fixture-only",
        accountId: "fixture-only",
        expires: DateTime.toEpochMillis(now) + 86_400_000,
        refresh: "fixture-only",
        type: "oauth" as const,
      }),
    reconcile: Effect.succeed(0),
    release: (input) =>
      Effect.succeed({
        ...lease,
        fencingEpoch: 2,
        revision: 2,
        sessionId: input.sessionId,
        state: "released" as const,
      }),
  } satisfies ProviderCredentialLeaseAuthority;
});
