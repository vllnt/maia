import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-03T12:00:00.000Z";
const options = { messageId: "request_01" };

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

/** One named case per answer or request the client has to refuse, so a failure names it. */
const refuses = (
  name: string,
  code: "invalid_request" | "invalid_response",
  run: () => Promise<unknown>,
) => {
  void test(name, () => assert.rejects(run(), hasCode(code)));
};

const placement = {
  capacity: { activeSessions: 0, maximumActiveSessions: 8 },
  executor: { accounts: 0, id: "codex-cli", registered: true },
  login: "signed-out",
  method: "session.placement.show",
  ready: false,
  reason: "Every codex-cli account is disabled or signed out.",
  refusal: { code: "configuration_invalid" },
} as const;

void test("placement sends a session.placement.show read for the executor it names", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(placement, seen).showSessionPlacement(
      { executor: "codex-cli" },
      options,
    ),
    placement,
  );
  assert.deepEqual(seen, [
    {
      method: "session.placement.show",
      parameters: { executor: "codex-cli" },
    },
  ]);
});

refuses(
  "placement refuses a refusal that carries no reason",
  "invalid_response",
  () => {
    const { reason: _reason, ...silent } = placement;
    return clientFor(silent).showSessionPlacement(
      { executor: "codex-cli" },
      options,
    );
  },
);

refuses(
  "placement refuses an answer for another executor",
  "invalid_response",
  () =>
    clientFor({
      ...placement,
      executor: { ...placement.executor, id: "claude-code" },
    }).showSessionPlacement({ executor: "codex-cli" }, options),
);

const hit = {
  at,
  field: "message",
  projectId: "project_01",
  role: "assistant",
  sessionId: "session_01",
  snippet: { ranges: [{ end: 6, start: 0 }], text: "deploy passed" },
  turnId: "turn_01",
} as const;
const searched = {
  items: [hit],
  method: "session.search",
  nextCursor: "page-2",
} as const;

void test("search sends a session.search read and returns its page", async () => {
  const seen: unknown[] = [];
  const parameters = { limit: 10, projectId: "project_01", query: "deploy" };
  assert.deepEqual(
    await clientFor(searched, seen).searchSessions(parameters, options),
    searched,
  );
  assert.deepEqual(seen, [{ method: "session.search", parameters }]);
});

refuses(
  "search refuses a highlight outside the snippet",
  "invalid_response",
  () =>
    clientFor({
      ...searched,
      items: [
        {
          ...hit,
          snippet: { ranges: [{ end: 99, start: 0 }], text: "deploy passed" },
        },
      ],
    }).searchSessions({ query: "deploy" }, options),
);

refuses(
  "search refuses a hit in another Project than the one it named",
  "invalid_response",
  () =>
    clientFor({
      ...searched,
      items: [{ ...hit, projectId: "project_other" }],
    }).searchSessions({ projectId: "project_01", query: "deploy" }, options),
);

refuses(
  "search refuses more hits than the limit it asked for",
  "invalid_response",
  () =>
    clientFor({
      ...searched,
      items: [hit, { ...hit, turnId: "turn_02" }],
    }).searchSessions({ limit: 1, query: "deploy" }, options),
);

refuses(
  "search refuses a query with surrounding space",
  "invalid_request",
  () => clientFor(searched).searchSessions({ query: " deploy" }, options),
);
