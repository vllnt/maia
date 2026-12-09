import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import {
  type LocalNodeRequestOptions,
  MaiaClientError,
  type MaiaTransport,
} from "../index.js";

import {
  createLocalNodeEffectClient,
  makeLocalNodeEffectClient,
} from "./effect.js";

const response = (
  envelope: ProtocolRequestEnvelope<unknown>,
  payload: unknown,
) => ({
  correlationId: envelope.messageId,
  kind: "response",
  messageId: "response_effect_client",
  payload,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const scripted = (
  payload: unknown,
): { readonly methods: string[]; readonly transport: MaiaTransport } => {
  const methods: string[] = [];
  return {
    methods,
    transport: {
      request: (envelope) => {
        const request = envelope.payload as { readonly method: string };
        methods.push(request.method);
        return Promise.resolve(response(envelope, payload));
      },
    },
  };
};

void test("runs an operation as an Effect value over a caller's transport", async () => {
  const { methods, transport } = scripted({
    ok: true,
    result: { items: [], method: "project.list" },
  });
  const client = createLocalNodeEffectClient(transport);
  const operation = client.listProjects(
    { afterCursor: "0", limit: 20 },
    { messageId: "request_effect_list" },
  );
  assert.deepEqual(methods, []);
  assert.deepEqual(await Effect.runPromise(operation), {
    items: [],
    method: "project.list",
  });
  assert.deepEqual(methods, ["project.list"]);
});

void test("fails typed with the Node's protocol error", async () => {
  const remote = {
    code: "resource_not_found",
    message: "The project was not found.",
    retryable: false,
  };
  const { transport } = scripted({ error: remote, ok: false });
  const error = await Effect.runPromise(
    Effect.flip(
      createLocalNodeEffectClient(transport).showProject(
        { projectId: "project_missing" },
        { messageId: "request_effect_show" },
      ),
    ),
  );
  assert.ok(error instanceof MaiaClientError);
  assert.equal(error.code, "remote_error");
  assert.deepEqual(error.remoteError, remote);
});

void test("reports an unverifiable mutation acknowledgement as an unknown outcome", async () => {
  const { transport } = scripted({ ok: true, result: { unexpected: true } });
  const error = await Effect.runPromise(
    Effect.flip(
      createLocalNodeEffectClient(transport).acquirePortLease(
        { commandId: "command_effect_lease", purpose: "dev-server" },
        { messageId: "request_effect_lease" },
      ),
    ),
  );
  assert.ok(error instanceof MaiaClientError);
  assert.equal(error.code, "outcome_unknown");
});

void test("hands deadlineAt to the requester with the rest of the options", async () => {
  const seen: LocalNodeRequestOptions[] = [];
  const client = makeLocalNodeEffectClient((_payload, _schema, options) => {
    seen.push(options);
    return Effect.fail(new MaiaClientError("cancelled", "Recorded."));
  });
  const options: LocalNodeRequestOptions = {
    deadlineAt: 5_000_000_000n,
    messageId: "request_effect_deadline",
  };

  await Effect.runPromise(
    Effect.exit(client.listProjects({ afterCursor: "0", limit: 20 }, options)),
  );
  await Effect.runPromise(
    Effect.exit(
      client.acquirePortLease(
        { commandId: "command_effect_deadline", purpose: "dev-server" },
        options,
      ),
    ),
  );

  assert.deepEqual(seen, [options, options]);
});

void test("readTerminalScreen returns validated snapshots and rejects mismatched rows", async () => {
  const screen = {
    altScreen: true,
    cols: 80,
    cursor: { col: 4, row: 1, visible: false },
    cursorSeq: "9",
    method: "terminal.screen",
    rows: ["┌──┐", "ok"],
    rowsCount: 2,
    terminalId: "terminal_01",
    title: "tui",
    truncated: false,
  } as const;
  const good = scripted({ ok: true, result: screen });
  assert.deepEqual(
    await Effect.runPromise(
      createLocalNodeEffectClient(good.transport).readTerminalScreen(
        { terminalId: "terminal_01" },
        { messageId: "request_terminal_screen" },
      ),
    ),
    screen,
  );
  assert.deepEqual(good.methods, ["terminal.screen"]);

  const bad = scripted({ ok: true, result: { ...screen, rowsCount: 3 } });
  const error = await Effect.runPromise(
    Effect.flip(
      createLocalNodeEffectClient(bad.transport).readTerminalScreen(
        { terminalId: "terminal_01" },
        { messageId: "request_terminal_screen_bad" },
      ),
    ),
  );
  assert.ok(error instanceof MaiaClientError);
  assert.equal(error.code, "invalid_response");
});
