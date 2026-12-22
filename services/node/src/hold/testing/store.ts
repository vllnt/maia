import type { HoldTarget } from "@maiaos/protocol";

import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  startSession,
  stopSessionForHold,
} from "../../session/storage/index.js";
import {
  listHoldFenceSessions,
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
  showSession,
} from "../../session/storage/record/index.js";
import {
  sendTurn,
  turnSendRequestDigest,
} from "../../session/turn/storage/index.js";
import type { HoldStoreContext } from "../preview.js";
import type { HoldResult } from "../request/index.js";
import { executeHoldStoreRequest } from "../store.js";

/** The connection the hold store takes, typed by the store's own context. */
type StoreDatabase = HoldStoreContext["database"];

export const actorId = "actor_local_user";
export const project: HoldTarget = { id: "project_01", kind: "project" };
const provider = {
  model: "openai-codex/gpt-5.5",
  poolId: "pool_default",
  providerId: "openai-codex",
};
let clock = 0;
/** Restarts the clock, so each test writes the same instants. */
export const resetClock = (): void => {
  clock = 0;
};
/** One strictly increasing second per call keeps every write ordered. */
export const tick = (): string =>
  new Date(
    Date.parse("2026-08-10T09:00:00.000Z") + ++clock * 1000,
  ).toISOString();
/** The second before `instant`. */
export const earlier = (instant: string): string =>
  new Date(Date.parse(instant) - 1000).toISOString();

export const context = (
  database: StoreDatabase,
  now = tick(),
): HoldStoreContext => ({
  actorId,
  database,
  fence: { list: listHoldFenceSessions, stop: stopSessionForHold },
  now,
});

export const run = (
  database: StoreDatabase,
  request: Parameters<typeof executeHoldStoreRequest>[1],
  now?: string,
): HoldResult => executeHoldStoreRequest(context(database, now), request);

export const preview = (
  database: StoreDatabase,
  input: {
    readonly commandId: string;
    readonly running: "keep" | "stop";
    readonly targets: readonly HoldTarget[];
  },
) => {
  const result = run(database, {
    method: "hold.place.preview",
    parameters: { ...input, reason: "Incident drill" },
  });
  if (result.method !== "hold.place.preview") throw new Error("preview");
  return result;
};

export const confirm = (
  database: StoreDatabase,
  value: ReturnType<typeof preview>,
  now?: string,
) => {
  const result = run(
    database,
    {
      method: "hold.place.confirm",
      parameters: {
        commandId: value.commandId,
        inputDigest: value.inputDigest,
        proof: value.proof,
        reason: value.reason,
        running: value.running,
        targets: value.targets,
      },
    },
    now,
  );
  if (result.method !== "hold.place.confirm") throw new Error("confirm");
  return result;
};

export const place = (
  database: StoreDatabase,
  input: Parameters<typeof preview>[1],
) => confirm(database, preview(database, input));

export const release = (
  database: StoreDatabase,
  holdId: string,
  commandId: string,
) => {
  const previewed = run(database, {
    method: "hold.release.preview",
    parameters: { commandId, expectedRevision: "1", holdId },
  });
  if (previewed.method !== "hold.release.preview") throw new Error("preview");
  return run(database, {
    method: "hold.release.confirm",
    parameters: {
      commandId,
      expectedRevision: "1",
      holdId,
      inputDigest: previewed.inputDigest,
      proof: previewed.proof,
    },
  });
};

export const createIdleSession = (
  database: StoreDatabase,
  commandId: string,
  workspaceId = "workspace_01",
) => {
  const parameters = { commandId, expectedRevision: "0", workspaceId } as const;
  return createSession(
    database,
    {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    tick(),
  ).session.id;
};

export const start = (
  database: StoreDatabase,
  sessionId: string,
  commandId: string,
) => {
  const parameters = { commandId, expectedRevision: "1", sessionId } as const;
  return startSession(
    database,
    {
      actorId,
      parameters,
      provider,
      requestDigest: sessionStartRequestDigest(parameters),
    },
    tick(),
  );
};

export const makeReadySession = (
  database: StoreDatabase,
  suffix: string,
): string => {
  const sessionId = createIdleSession(database, `command_create_${suffix}`);
  start(database, sessionId, `command_start_${suffix}`);
  claimQueuedSessionActivation(database, sessionId, tick());
  completeSessionActivation(
    database,
    {
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_${suffix}`,
      runtimeThreadId: `runtime_thread_${suffix}`,
      sessionId,
    },
    tick(),
  );
  return sessionId;
};

export const send = (
  database: StoreDatabase,
  sessionId: string,
  commandId: string,
) => {
  const parameters = {
    commandId,
    expectedRevision: showSession(database, sessionId).session.revision,
    input: { text: `Prompt ${commandId}`, type: "text" },
    sessionId,
  } as const;
  return sendTurn(
    database,
    { actorId, parameters, requestDigest: turnSendRequestDigest(parameters) },
    tick(),
  ).turn;
};
