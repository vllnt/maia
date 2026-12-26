import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeTestCli } from "../../testing/cli.js";

import { createIo, makeDependencies } from "./testing/dependencies.js";
import { receipt, session } from "./testing/sessions.js";

void test("parses compact durable session commands", async () => {
  let createInput: unknown;
  let eventInput: unknown;
  let startInput: unknown;
  const dependencies = makeDependencies({
    createSession: (input) => {
      createInput = input;
      return Effect.succeed({
        ok: true,
        value: {
          delivery: "new",
          method: "session.create",
          receipt,
          session,
        },
      });
    },
    listSessionEvents: (input) => {
      eventInput = input;
      return Effect.succeed({
        ok: true,
        value: {
          headSessionCursor: "1",
          items: [],
          method: "session.events.list",
          sessionId: session.id,
        },
      });
    },
    startSession: (input) => {
      startInput = input;
      return Effect.succeed({
        ok: true,
        value: {
          delivery: "new",
          method: "session.start",
          receipt: {
            ...receipt,
            aggregateRevision: "2",
            method: "session.start",
          },
          session: {
            ...session,
            revision: "2",
            state: "starting",
          },
        },
      });
    },
  });
  const cli = makeTestCli(dependencies);
  const createCapture = createIo();
  const piCreateCapture = createIo();
  const eventCapture = createIo();

  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--json",
      ],
      "0.0.0",
      createCapture.io,
    ),
    0,
  );
  assert.deepEqual(createInput, {
    commandId: receipt.commandId,
    workspaceId: session.workspaceId,
  });
  assert.equal(
    JSON.parse(createCapture.stdout.join("")).result.result.sessionId,
    session.id,
  );

  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        session.workspaceId,
        "--runtime",
        "pi",
      ],
      "0.0.0",
      piCreateCapture.io,
    ),
    64,
  );
  assert.match(piCreateCapture.stderr.join(""), /unknown option/u);

  assert.equal(
    await cli(
      [
        "session",
        "events",
        "list",
        "--session",
        session.id,
        "--after",
        "1",
        "--limit",
        "2",
      ],
      "0.0.0",
      eventCapture.io,
    ),
    0,
  );
  assert.deepEqual(eventInput, {
    afterSessionCursor: "1",
    limit: 2,
    sessionId: session.id,
  });

  const startCapture = createIo();
  assert.equal(
    await cli(
      [
        "session",
        "start",
        session.id,
        "--expected-revision",
        "1",
        "--command-id",
        "command_start_01",
        "--no-wait",
        "--json",
      ],
      "0.0.0",
      startCapture.io,
    ),
    0,
  );
  assert.deepEqual(startInput, {
    commandId: "command_start_01",
    expectedRevision: "1",
    sessionId: session.id,
  });
  assert.deepEqual(JSON.parse(startCapture.stdout.join("")).result.result, {
    delivery: "new",
    receipt: {
      ...receipt,
      aggregateRevision: "2",
      method: "session.start",
    },
    revision: "2",
    sessionId: session.id,
    state: "starting",
  });
});
