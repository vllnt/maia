import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  liveTerminalObserverAttachParametersSchema,
  liveTerminalObserverAttachResultSchema,
  liveTerminalObserverCheckResultSchema,
} from "../index.js";
import { MAX_TERMINAL_OBSERVER_CHECK_RESPONSE_BYTES } from "../session/index.js";
import {
  capability,
  outputChunk,
  outputEvent,
  recordedAt,
  terminal,
} from "../testing/running-terminal.js";

describe("live terminal contract", () => {
  test("uses caller-stable expiring observer attachments and check renewal", () => {
    const attach = {
      afterCursor: "0",
      attachId: "attach_01",
      commandId: "command_attach_01",
      requestedLeaseDurationMs: 30_000,
      terminalId: terminal.id,
    } as const;
    assert.deepEqual(
      liveTerminalObserverAttachParametersSchema.parse(attach),
      attach,
    );
    const duplicateAttachment = {
      attachId: attach.attachId,
      capability,
      delivery: "duplicate",
      expiresAt: recordedAt,
      method: "terminal.observer.attach",
      observerId: attach.attachId,
      renewal: "successful-check-renews",
      snapshot: {
        headCursor: "1",
        oldestAvailableCursor: "1",
        retainedBytes: 7,
        retainedLines: 1,
        tail: [outputChunk],
        terminal,
      },
      terminalGeneration: 1,
    } as const;
    const firstDuplicate =
      liveTerminalObserverAttachResultSchema.parse(duplicateAttachment);
    const secondDuplicate =
      liveTerminalObserverAttachResultSchema.parse(duplicateAttachment);
    assert.equal(firstDuplicate.observerId, attach.attachId);
    assert.deepEqual(secondDuplicate, firstDuplicate);
    assert.equal(
      liveTerminalObserverCheckResultSchema.parse({
        capability,
        events: [outputEvent],
        headCursor: "1",
        leaseExpiresAt: recordedAt,
        method: "terminal.observer.check",
        observerId: attach.attachId,
        renewal: "successful-check-renewed",
        terminalGeneration: 1,
        terminalId: terminal.id,
        timedOut: false,
      }).renewal,
      "successful-check-renewed",
    );
  });

  test("bounds observer response bytes independently of event count", () => {
    const large = {
      ...outputEvent,
      bytesBase64: Buffer.alloc(32 * 1024).toString("base64"),
    };
    const events = Array.from({ length: 16 }, (_, index) => ({
      ...large,
      cursor: String(index + 1),
    }));
    assert.equal(
      Buffer.byteLength(JSON.stringify({ events }), "utf8") >=
        MAX_TERMINAL_OBSERVER_CHECK_RESPONSE_BYTES,
      true,
    );
    assert.equal(
      liveTerminalObserverCheckResultSchema.safeParse({
        capability,
        events,
        headCursor: "16",
        leaseExpiresAt: recordedAt,
        method: "terminal.observer.check",
        observerId: "attach_01",
        renewal: "successful-check-renewed",
        terminalGeneration: 1,
        terminalId: terminal.id,
        timedOut: false,
      }).success,
      false,
    );
  });

  test("rejects timed-out observer checks that also deliver events", () => {
    const result = {
      capability,
      events: [outputEvent],
      headCursor: "1",
      leaseExpiresAt: recordedAt,
      method: "terminal.observer.check",
      observerId: "attach_01",
      renewal: "successful-check-renewed",
      terminalGeneration: 1,
      terminalId: terminal.id,
      timedOut: true,
    } as const;
    assert.equal(
      liveTerminalObserverCheckResultSchema.safeParse(result).success,
      false,
    );
    assert.equal(
      liveTerminalObserverCheckResultSchema.safeParse({
        ...result,
        events: [],
        timedOut: false,
      }).success,
      true,
    );
  });
});
