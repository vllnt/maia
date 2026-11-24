import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

void test("lists the children of one Session and returns each child's parent", async () => {
  const parameters = {
    afterCursor: "0",
    limit: 20,
    parentSessionId: "session_parent",
  } as const;
  const child = {
    createdAt: "2026-08-10T08:00:00.000Z",
    id: "session_child",
    parentSessionId: "session_parent",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 4,
    state: "idle",
    updatedAt: "2026-08-10T08:00:00.000Z",
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  } as const;
  let observedParameters: unknown;
  let callCount = 0;
  const client = createLocalNodeClient({
    request(envelope) {
      callCount += 1;
      observedParameters = (
        envelope.payload as { readonly parameters: unknown }
      ).parameters;
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: "response_children",
        payload: {
          ok: true,
          result: { items: [child], method: "session.list" },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  const listed = await client.listSessions(parameters, {
    messageId: "request_children",
  });
  assert.deepEqual(observedParameters, parameters);
  assert.deepEqual(listed.items, [child]);
  await assert.rejects(
    client.listSessions(
      { ...parameters, parentSessionId: "" },
      { messageId: "request_children_empty" },
    ),
    (error: unknown) =>
      error instanceof MaiaClientError && error.code === "invalid_request",
  );
  assert.equal(callCount, 1);
});
