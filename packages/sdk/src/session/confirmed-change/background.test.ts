import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import { createLocalNodeClient, MaiaClientError } from "../../index.js";

const at = "2026-10-03T12:00:00.000Z";
const options = { messageId: "request_01" };
const SESSION = "session_01";

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response" as const,
        messageId: "response_01",
        payload: { ok: true as const, result },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });

const hasCode =
  (code: string) =>
  (error: unknown): boolean =>
    error instanceof MaiaClientError && error.code === code;

/** One named case per answer the client has to refuse, so a failure names it. */
const refuses = (
  name: string,
  code: "invalid_response" | "outcome_unknown",
  run: () => Promise<unknown>,
) => {
  void test(name, () => assert.rejects(run(), hasCode(code)));
};

const job = {
  id: "task_01",
  kind: "shell",
  label: "pnpm test",
  marked: false,
  startedAt: at,
  state: "running",
  stoppable: true,
} as const;
const listed = {
  jobs: [job],
  method: "session.background.list",
  observed: true,
  observedAt: at,
  sessionId: SESSION,
} as const;

const command = {
  commandId: "command_bg",
  jobId: job.id,
  sessionId: SESSION,
} as const;
const seal = {
  inputDigest: "a".repeat(64),
  proof: "B".repeat(43),
  validUntil: at,
} as const;
const previewed = {
  ...command,
  ...seal,
  job,
  method: "session.background.cancel.preview",
} as const;
const confirmation = { ...command, ...seal } as const;

const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "2",
  commandId: command.commandId,
  createdAt: at,
  eventCursor: "7",
  method: "session.background.cancel.confirm",
  receiptId: "receipt_bg",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: SESSION, type: "session-background" },
  updatedAt: at,
} as const;
const stopped = {
  ...command,
  delivery: "new",
  method: "session.background.cancel.confirm",
  receipt,
} as const;

void test("the background list sends a session.background.list read for the Session it names", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(listed, seen).listSessionBackgroundJobs(
      { sessionId: SESSION },
      options,
    ),
    listed,
  );
  assert.deepEqual(seen, [
    { method: "session.background.list", parameters: { sessionId: SESSION } },
  ]);
});

refuses(
  "the background list refuses the jobs of another Session",
  "invalid_response",
  () =>
    clientFor({
      ...listed,
      sessionId: "session_other",
    }).listSessionBackgroundJobs({ sessionId: SESSION }, options),
);

void test("a stop preview binds its command, Session and job", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(previewed, seen).previewSessionBackgroundCancel(
      command,
      options,
    ),
    previewed,
  );
  assert.deepEqual(seen, [
    { method: "session.background.cancel.preview", parameters: command },
  ]);
});

refuses(
  "a stop preview refuses a preview of another job",
  "invalid_response",
  () =>
    clientFor({
      ...previewed,
      job: { ...job, id: "task_02" },
      jobId: "task_02",
    }).previewSessionBackgroundCancel(command, options),
);

refuses(
  "a stop preview refuses a preview of another command",
  "invalid_response",
  () =>
    clientFor({
      ...previewed,
      commandId: "command_other",
    }).previewSessionBackgroundCancel(command, options),
);

void test("a stop confirmation returns the stop under its receipt for the Session's background jobs", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(stopped, seen).confirmSessionBackgroundCancel(
      confirmation,
      options,
    ),
    stopped,
  );
  assert.deepEqual(seen, [
    { method: "session.background.cancel.confirm", parameters: confirmation },
  ]);
});

refuses(
  "a stop confirmation refuses a receipt of another command",
  "outcome_unknown",
  () =>
    clientFor({
      ...stopped,
      receipt: { ...receipt, commandId: "command_other" },
    }).confirmSessionBackgroundCancel(confirmation, options),
);

refuses(
  "a stop confirmation refuses a stop of another Session",
  "outcome_unknown",
  () =>
    clientFor(stopped).confirmSessionBackgroundCancel(
      { ...confirmation, sessionId: "session_other" },
      options,
    ),
);

refuses(
  "a stop confirmation refuses a stop of another job",
  "outcome_unknown",
  () =>
    clientFor(stopped).confirmSessionBackgroundCancel(
      { ...confirmation, jobId: "task_02" },
      options,
    ),
);
