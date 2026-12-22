import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import { createLocalNodeClient, MaiaClientError } from "../../index.js";

const at = "2026-10-03T12:00:00.000Z";
const options = { messageId: "request_01" };
const SESSION = "session_01";
const head = "a".repeat(40);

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

const status = {
  baseRef: "main",
  changedFiles: 0,
  dirty: false,
  headRevision: head,
  method: "session.git.status",
  observedAt: at,
  sessionId: SESSION,
} as const;

const sealed = {
  body: "",
  commandId: "command_ship",
  draft: false,
  headRevision: head,
  inputDigest: "d".repeat(64),
  proof: "B".repeat(43),
  sessionId: SESSION,
  title: "fix: the build",
  tree: "b".repeat(40),
  validUntil: at,
} as const;
const previewed = {
  ...sealed,
  branch: "maia/fix",
  deletions: 0,
  files: [],
  insertions: 0,
  method: "session.git.ship.preview",
  pullRequest: { action: "create", base: "main" },
  push: { branch: "maia/fix", commits: 1, repository: "o/r" },
  totalFiles: 0,
} as const;
const shipRequest = { commandId: "command_ship", sessionId: SESSION } as const;

const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "2",
  commandId: "command_ship",
  createdAt: at,
  eventCursor: "7",
  method: "session.git.ship.confirm",
  receiptId: "receipt_ship",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: SESSION, type: "session" },
  updatedAt: at,
} as const;
const shipped = {
  branch: "maia/fix",
  commandId: "command_ship",
  committed: false,
  delivery: "new",
  method: "session.git.ship.confirm",
  pullRequest: {
    action: "created",
    number: 7,
    url: "https://github.com/o/r/pull/7",
  },
  receipt,
  repository: "o/r",
  revision: head,
  sessionId: SESSION,
} as const;
const shippedWithReceipt = (change: object) => ({
  ...shipped,
  receipt: { ...receipt, ...change },
});

void test("the Git status sends a session.git.status read for the Session it names", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(status, seen).showSessionGitStatus(
      { sessionId: SESSION },
      options,
    ),
    status,
  );
  assert.deepEqual(seen, [
    { method: "session.git.status", parameters: { sessionId: SESSION } },
  ]);
});

refuses(
  "the Git status refuses a status of another Session",
  "invalid_response",
  () =>
    clientFor({ ...status, sessionId: "session_other" }).showSessionGitStatus(
      { sessionId: SESSION },
      options,
    ),
);

void test("a ship preview binds its command and Session", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(previewed, seen).previewSessionGitShip(
      shipRequest,
      options,
    ),
    previewed,
  );
  assert.deepEqual(seen, [
    { method: "session.git.ship.preview", parameters: shipRequest },
  ]);
});

refuses(
  "a ship preview refuses a preview of another command",
  "invalid_response",
  () =>
    clientFor({
      ...previewed,
      commandId: "command_other",
    }).previewSessionGitShip(shipRequest, options),
);

refuses(
  "a ship preview refuses a preview of another Session",
  "invalid_response",
  () =>
    clientFor({
      ...previewed,
      sessionId: "session_other",
    }).previewSessionGitShip(shipRequest, options),
);

void test("a ship confirmation returns the shipped branch under its receipt", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(shipped, seen).confirmSessionGitShip(sealed, options),
    shipped,
  );
  assert.deepEqual(seen, [
    { method: "session.git.ship.confirm", parameters: sealed },
  ]);
});

refuses(
  "a ship confirmation refuses a receipt of another command",
  "outcome_unknown",
  () =>
    clientFor(
      shippedWithReceipt({ commandId: "command_other" }),
    ).confirmSessionGitShip(sealed, options),
);

refuses(
  "a ship confirmation refuses a receipt that targets another Session",
  "outcome_unknown",
  () =>
    clientFor(
      shippedWithReceipt({ target: { id: "session_other", type: "session" } }),
    ).confirmSessionGitShip(sealed, options),
);

refuses(
  "a ship confirmation refuses a receipt of another method",
  "outcome_unknown",
  () =>
    clientFor(
      shippedWithReceipt({ method: "session.rename" }),
    ).confirmSessionGitShip(sealed, options),
);

refuses(
  "a ship confirmation refuses a ship of another Session",
  "outcome_unknown",
  () =>
    clientFor(shipped).confirmSessionGitShip(
      { ...sealed, sessionId: "session_other" },
      options,
    ),
);
