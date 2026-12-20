import assert from "node:assert/strict";

import { describe, test } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../../coordinator-tool/index.js";
import { MAIA_PROTOCOL_VERSION } from "../../envelope/index.js";
import {
  agentExposureOf,
  MAIA_FEATURE_OPERATIONS,
} from "../../feature/index.js";
import {
  LOCAL_NODE_REQUEST_METHODS,
  localNodeSuccessEnvelopeSchema,
  MAX_LOCAL_NODE_FRAME_BYTES,
} from "../../local-node/index.js";
import { SESSION_ROLE_OPERATIONS } from "../../session-guard/index.js";
import {
  terminalEventsListResultSchema,
  terminalListResultSchema,
  terminalReadResultSchema,
  terminalSchema,
  terminalShowResultSchema,
} from "../index.js";

import { MAX_TERMINAL_RESPONSE_BYTES } from "./session/index.js";
import {
  outputChunk,
  outputEvent,
  terminal,
} from "./testing/running-terminal.js";

describe("live terminal contract", () => {
  test("evolves the original durable terminal aggregate and queries", () => {
    assert.deepEqual(terminalSchema.parse(terminal), terminal);
    assert.deepEqual(
      terminalListResultSchema.parse({
        items: [terminal],
        method: "terminal.list",
      }).items,
      [terminal],
    );
    assert.deepEqual(
      terminalShowResultSchema.parse({
        method: "terminal.show",
        terminal,
      }).terminal,
      terminal,
    );
    assert.deepEqual(
      terminalReadResultSchema.parse({
        headChunkCursor: "1",
        items: [outputChunk],
        method: "terminal.read",
        terminalId: terminal.id,
      }).items[0],
      outputChunk,
    );
  });

  test("keeps every Terminal operation with a person in a trusted client", () => {
    // A person's Terminal runs with the person's authority (D-175), so no
    // agent, coordinator (MCP), voice or Session tool may reach it. TM7 owns
    // agent terminals and their containment.
    const methods = LOCAL_NODE_REQUEST_METHODS.filter((method) =>
      method.startsWith("terminal."),
    );
    assert.ok(methods.includes("terminal.create"));
    assert.ok(methods.includes("terminal.input.write"));
    methods.forEach((method) => {
      assert.notEqual(agentExposureOf(method).access, "eligible", method);
    });
    const terminalOperations = MAIA_FEATURE_OPERATIONS.filter((operation) =>
      operation.method.startsWith("terminal."),
    );
    assert.ok(terminalOperations.length > 0);
    terminalOperations.forEach(({ method, projections }) => {
      assert.equal(projections.coordinator, false, method);
      assert.equal(projections.voice, false, method);
    });
    const tools = [
      ...COORDINATOR_TOOL_OPERATIONS,
      ...Object.values(SESSION_ROLE_OPERATIONS).flat(),
    ];
    assert.deepEqual(
      tools.filter((operation) => operation.startsWith("terminal.")),
      [],
    );
    assert.equal(
      terminalOperations.find(({ method }) => method === "terminal.create")
        ?.policy.confirmation,
      "trusted-client-required",
    );
  });

  test("bounds durable pages below the authenticated local frame", () => {
    const nearLimitEvents = Array.from({ length: 32 }, (_, index) => ({
      ...outputEvent,
      bytesBase64: Buffer.alloc(16 * 1024).toString("base64"),
      cursor: String(index + 1),
    }));
    const nearLimitPage = terminalEventsListResultSchema.parse({
      headTerminalCursor: "32",
      items: nearLimitEvents,
      method: "terminal.events.list",
      terminalId: terminal.id,
    });
    assert.equal(
      Buffer.byteLength(JSON.stringify(nearLimitPage), "utf8") <
        MAX_TERMINAL_RESPONSE_BYTES,
      true,
    );
    const envelope = localNodeSuccessEnvelopeSchema.parse({
      kind: "response",
      messageId: "message_terminal_events_01",
      payload: { ok: true, result: nearLimitPage },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    });
    assert.equal(
      Buffer.byteLength(JSON.stringify(envelope), "utf8") <
        MAX_LOCAL_NODE_FRAME_BYTES,
      true,
    );
    const overLimitEvents = nearLimitEvents.map((event) => ({
      ...event,
      bytesBase64: Buffer.alloc(32 * 1024).toString("base64"),
    }));
    assert.equal(
      terminalEventsListResultSchema.safeParse({
        headTerminalCursor: "32",
        items: overLimitEvents,
        method: "terminal.events.list",
        terminalId: terminal.id,
      }).success,
      false,
    );
  });
});
