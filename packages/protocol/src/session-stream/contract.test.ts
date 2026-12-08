import { describe, expect, it } from "vitest";

import { MAIA_PROTOCOL_VERSION } from "../envelope/index.js";
import {
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_SCHEMA_VERSION,
} from "../local-node/index.js";

import {
  MAX_SESSION_ATTACH_BATCH_RECORDS,
  MAX_SESSION_HTML_FILE_BYTES,
  MAX_SESSION_ITEM_DIFF_BYTES,
  MAX_SESSION_ITEM_HTML_BYTES,
  MAX_SESSION_ITEM_PATH_BYTES,
  MAX_SESSION_ITEM_TEXT_BYTES,
  MAX_SESSION_OPEN_ITEMS,
  SESSION_ITEM_KINDS,
  SESSION_STREAM_SCHEMA_VERSION,
  sessionAttachFrameSchema,
  sessionAttachSubscribeSchema,
  sessionItemSchema,
  sessionStreamRecordSchema,
} from "./contract.js";

const record = {
  epoch: "instance_node",
  recordedAt: "2026-10-02T10:00:00.000Z",
  schemaVersion: SESSION_STREAM_SCHEMA_VERSION,
  sequence: 7,
  sessionId: "session_live",
  turnId: "turn_01",
} as const;

const htmlFile = {
  byteLength: 13,
  digest: `sha256:${"a".repeat(64)}`,
  path: "reports/index.html",
} as const;

const items = [
  { kind: "message", role: "assistant", text: "Hello" },
  { kind: "message", role: "user", text: "", truncated: true },
  { kind: "reasoning", text: "**Reading** the README" },
  {
    arguments: '{"path":"README.md"}',
    kind: "tool_call",
    name: "read",
    output: "hello",
  },
  { command: "cat README.md", exitCode: 0, kind: "command", output: "hello" },
  {
    changes: [{ change: "add", diff: "note\n", path: "notes.txt" }],
    kind: "file_change",
  },
  { kind: "approval_request", summary: "Run rm -rf build?" },
  {
    kind: "error",
    message: "The model rejected the request.",
    retrying: false,
  },
  {
    cachedInputTokens: 0,
    inputTokens: 10,
    kind: "usage",
    modelCallCount: 2,
    outputTokens: 2,
    reasoningOutputTokens: 0,
    totalTokens: 12,
  },
  { html: "<p>inline</p>", kind: "html" },
  { file: { ...htmlFile, byteLength: 0 }, html: "", kind: "html" },
  { file: htmlFile, html: "<p>a file</p>", kind: "html" },
  {
    file: {
      byteLength: MAX_SESSION_HTML_FILE_BYTES,
      digest: `sha256:${"0".repeat(64)}`,
      path: "large.html",
    },
    kind: "html",
  },
] as const;

const frame = {
  correlationId: "request_attach",
  operationId: "session.attach",
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  streamId: "stream_attach",
} as const;

describe("Session item vocabulary", () => {
  it("covers every declared item kind", () => {
    expect(items.map((item) => item.kind)).toEqual(
      expect.arrayContaining([...SESSION_ITEM_KINDS]),
    );
    expect(items.map((item) => sessionItemSchema.parse(item))).toEqual(items);
  });

  it("rejects unknown kinds, excess fields and unbounded text", () => {
    const invalid = [
      { kind: "thought", text: "x" },
      { kind: "message", role: "assistant", secret: "y", text: "x" },
      { kind: "message", role: "system", text: "x" },
      {
        kind: "message",
        role: "assistant",
        text: "é".repeat(MAX_SESSION_ITEM_TEXT_BYTES / 2 + 1),
      },
      { encryptedContent: "blob", kind: "reasoning", text: "x" },
      {
        changes: [
          {
            change: "update",
            diff: "x".repeat(MAX_SESSION_ITEM_DIFF_BYTES),
            path: "a",
          },
          { change: "update", diff: "y", path: "b" },
        ],
        kind: "file_change",
      },
      { kind: "error", message: "" },
      {
        cachedInputTokens: -1,
        inputTokens: 1,
        kind: "usage",
        outputTokens: 1,
        reasoningOutputTokens: 0,
        totalTokens: 1,
      },
      {
        cachedInputTokens: 0,
        inputTokens: 1,
        kind: "usage",
        modelCallCount: 1.5,
        outputTokens: 1,
        reasoningOutputTokens: 0,
        totalTokens: 2,
      },
    ];
    expect(
      invalid.map((value) => sessionItemSchema.safeParse(value).success),
    ).toEqual(invalid.map(() => false));
  });

  it("refuses an html item without a page, over its bounds or outside the worktree", () => {
    const invalid = [
      { kind: "html" },
      { html: "é".repeat(MAX_SESSION_ITEM_HTML_BYTES / 2 + 1), kind: "html" },
      { html: "<p>x</p>", kind: "html", truncated: true },
      { file: { ...htmlFile, content: "<p>x</p>" }, kind: "html" },
      {
        file: { ...htmlFile, byteLength: MAX_SESSION_HTML_FILE_BYTES + 1 },
        kind: "html",
      },
      { file: { ...htmlFile, byteLength: -1 }, kind: "html" },
      { file: { ...htmlFile, byteLength: 1.5 }, kind: "html" },
      { file: { ...htmlFile, digest: "a".repeat(64) }, kind: "html" },
      {
        file: { ...htmlFile, digest: `sha256:${"A".repeat(64)}` },
        kind: "html",
      },
      ...[
        "",
        "/srv/worktree/index.html",
        "../index.html",
        "reports/../../index.html",
        "./index.html",
        "reports//index.html",
        "reports\\index.html",
        "reports/index.html\0",
        `${"a".repeat(MAX_SESSION_ITEM_PATH_BYTES)}.html`,
      ].map((path) => ({ file: { ...htmlFile, path }, kind: "html" })),
    ];
    expect(
      invalid.map((value) => sessionItemSchema.safeParse(value).success),
    ).toEqual(invalid.map(() => false));
  });

  it("keeps an html item's text within one attach frame at JSON's worst escaping, six bytes a character", () => {
    const html = String.fromCodePoint(1).repeat(MAX_SESSION_ITEM_HTML_BYTES);
    expect(sessionItemSchema.parse({ html, kind: "html" })).toEqual({
      html,
      kind: "html",
    });
    expect(JSON.stringify(html).length).toBeLessThan(
      MAX_NODE_API_OBSERVATION_FRAME_BYTES - 4096,
    );
  });
});

describe("Session stream records", () => {
  it("accepts each record type with an exact owner sequence", () => {
    const records = [
      { ...record, type: "turn.started" },
      {
        ...record,
        extension: { data: { itemType: "agentMessage" }, namespace: "codex" },
        item: items[0],
        itemId: "item_8",
        type: "item.started",
      },
      { ...record, delta: "Hel", itemId: "item_8", type: "item.delta" },
      {
        ...record,
        item: items[0],
        itemId: "item_8",
        status: "completed",
        type: "item.completed",
      },
      { ...record, status: "interrupted", type: "turn.completed" },
    ];
    expect(
      records.map((value) => sessionStreamRecordSchema.parse(value)),
    ).toEqual(records);
  });

  it("rejects missing epochs, non-positive or inexact sequences and empty deltas", () => {
    const { epoch: _epoch, ...withoutEpoch } = record;
    const invalid = [
      { ...withoutEpoch, type: "turn.started" },
      { ...record, sequence: 0, type: "turn.started" },
      { ...record, sequence: 1.5, type: "turn.started" },
      {
        ...record,
        sequence: Number.MAX_SAFE_INTEGER + 1,
        type: "turn.started",
      },
      { ...record, delta: "", itemId: "item_8", type: "item.delta" },
      { ...record, status: "running", type: "turn.completed" },
      {
        ...record,
        schemaVersion: "maia.session-stream/v0",
        type: "turn.started",
      },
      {
        ...record,
        extension: { data: "x".repeat(5000), namespace: "codex" },
        item: items[0],
        itemId: "item_8",
        type: "item.started",
      },
    ];
    expect(
      invalid.map(
        (value) => sessionStreamRecordSchema.safeParse(value).success,
      ),
    ).toEqual(invalid.map(() => false));
  });
});

describe("session.attach transport", () => {
  const subscribe = {
    authentication: { scheme: "maia.node.bearer/v1", token: "a".repeat(43) },
    kind: "subscribe",
    messageId: "request_attach",
    operationId: "session.attach",
    parameters: { sessionId: "session_live" },
    protocolVersion: MAIA_PROTOCOL_VERSION,
    schemaVersion: NODE_API_SCHEMA_VERSION,
  } as const;

  it("accepts a subscription with or without a cursor", () => {
    expect(sessionAttachSubscribeSchema.parse(subscribe)).toEqual(subscribe);
    const resumed = {
      ...subscribe,
      parameters: {
        after: { epoch: "instance_node", sequence: 0 },
        sessionId: "session_live",
      },
    };
    expect(sessionAttachSubscribeSchema.parse(resumed)).toEqual(resumed);
  });

  it("rejects a subscription for another operation or without a Session", () => {
    const invalid = [
      { ...subscribe, operationId: "observe.events" },
      { ...subscribe, parameters: {} },
      {
        ...subscribe,
        parameters: { after: { sequence: 3 }, sessionId: "session_live" },
      },
      { ...subscribe, authentication: undefined },
    ];
    expect(
      invalid.map(
        (value) => sessionAttachSubscribeSchema.safeParse(value).success,
      ),
    ).toEqual(invalid.map(() => false));
  });

  it("accepts the attach frame sequence", () => {
    const frames = [
      {
        ...frame,
        data: {
          epoch: "instance_node",
          mode: "replay",
          sessionId: "session_live",
        },
        kind: "attached",
        terminal: false,
      },
      {
        ...frame,
        data: { records: [{ ...record, type: "turn.started" }] },
        kind: "records",
        terminal: false,
      },
      {
        ...frame,
        data: {
          openItems: [
            {
              itemId: "item_8",
              kind: "message",
              sequence: 9,
              text: "Hel",
              turnId: "turn_01",
            },
          ],
          sequence: 9,
        },
        kind: "synchronized",
        terminal: false,
      },
      { ...frame, data: { sequence: 9 }, kind: "heartbeat", terminal: false },
      {
        ...frame,
        data: { reason: "backpressure", recovery: "reattach-after-cursor" },
        kind: "resync",
        terminal: true,
      },
      {
        ...frame,
        data: {
          error: {
            code: "resource_not_found",
            message: "The Session does not exist.",
            retryable: false,
          },
        },
        kind: "error",
        terminal: true,
      },
    ];
    expect(
      frames.map((value) => sessionAttachFrameSchema.parse(value)),
    ).toEqual(frames);
  });

  it("rejects oversized batches, extra open items and a non-terminal resync", () => {
    const openItem = {
      itemId: "item_8",
      kind: "message",
      sequence: 9,
      text: "",
      turnId: "turn_01",
    };
    const invalid = [
      { ...frame, data: { records: [] }, kind: "records", terminal: false },
      {
        ...frame,
        data: {
          records: Array.from(
            { length: MAX_SESSION_ATTACH_BATCH_RECORDS + 1 },
            (_, index) => ({
              ...record,
              sequence: index + 1,
              type: "turn.started",
            }),
          ),
        },
        kind: "records",
        terminal: false,
      },
      {
        ...frame,
        data: {
          openItems: Array.from(
            { length: MAX_SESSION_OPEN_ITEMS + 1 },
            () => openItem,
          ),
          sequence: 9,
        },
        kind: "synchronized",
        terminal: false,
      },
      {
        ...frame,
        data: { reason: "backpressure", recovery: "reattach-after-cursor" },
        kind: "resync",
        terminal: false,
      },
      {
        ...frame,
        data: { sequence: 1 },
        kind: "heartbeat",
        operationId: "observe.events",
        terminal: false,
      },
    ];
    expect(
      invalid.map((value) => sessionAttachFrameSchema.safeParse(value).success),
    ).toEqual(invalid.map(() => false));
  });
});
