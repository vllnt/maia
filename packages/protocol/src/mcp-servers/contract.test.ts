import { describe, expect, it } from "vitest";

import { agentExposureOf } from "../feature/index.js";
import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  MAX_MCP_SERVERS,
  mcpServerChangeSchema,
  mcpServerRecordSchema,
  mcpServersChangeConfirmParametersSchema,
  mcpServersChangeConfirmResultSchema,
  mcpServersChangePreviewParametersSchema,
  mcpServersChangePreviewResultSchema,
  mcpServersListParametersSchema,
  mcpServersListResultSchema,
  mcpServerSpecSchema,
} from "./index.js";

const at = "2026-12-01T00:00:00.000Z";
const later = "2026-12-01T00:00:30.000Z";
const digest = `sha256:${"b".repeat(64)}`;
const proof = "p".repeat(43);
const stdio = {
  name: "docs",
  transport: {
    args: ["--root", "/srv/docs"],
    command: "/usr/local/bin/docs-mcp",
    kind: "stdio",
  },
} as const;
const http = {
  name: "search",
  transport: { kind: "http", url: "https://mcp.example.com/mcp" },
} as const;
const record = {
  actorId: "actor_local_user",
  createdAt: at,
  name: "docs",
  revision: "1",
  schemaVersion: "maia.mcp-server/v1",
  state: "active",
  transport: stdio.transport,
  updatedAt: at,
} as const;
const removed = {
  ...record,
  revision: "2",
  state: "removed",
  updatedAt: later,
} as const;
const remove = { expectedRevision: "1", kind: "remove", name: "docs" } as const;
const receiptFor = (value: typeof record | typeof removed) => ({
  actorId: record.actorId,
  aggregateRevision: value.revision,
  commandId: "command_mcp_01",
  createdAt: value.updatedAt,
  eventCursor: "7",
  method: "mcp.servers.change.confirm",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "docs", type: "mcp_server" },
  updatedAt: value.updatedAt,
});
const confirmed = (
  kind: "add" | "remove",
  server: typeof record | typeof removed,
) => ({
  actorId: record.actorId,
  commandId: "command_mcp_01",
  delivery: "new",
  inputDigest: digest,
  kind,
  method: "mcp.servers.change.confirm",
  receipt: receiptFor(server),
  server,
});
const preview = {
  actorId: record.actorId,
  change: remove,
  commandId: "command_mcp_01",
  current: record,
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  method: "mcp.servers.change.preview",
  proof,
} as const;

describe("MCP server registry contract", () => {
  it("registers strict operations that only a person changes", () => {
    const cases = [
      [
        "mcp.servers.list",
        mcpServersListParametersSchema,
        {},
        mcpServersListResultSchema,
        { items: [record], method: "mcp.servers.list" },
      ],
      [
        "mcp.servers.change.preview",
        mcpServersChangePreviewParametersSchema,
        { change: remove, commandId: "command_mcp_01" },
        mcpServersChangePreviewResultSchema,
        preview,
      ],
      [
        "mcp.servers.change.confirm",
        mcpServersChangeConfirmParametersSchema,
        {
          change: remove,
          commandId: "command_mcp_01",
          inputDigest: digest,
          proof,
        },
        mcpServersChangeConfirmResultSchema,
        confirmed("remove", removed),
      ],
    ] as const;
    cases.forEach(([method, input, parameters, output, result]) => {
      expect(input.parse(parameters)).toEqual(parameters);
      expect(output.parse(result)).toEqual(result);
      expect(
        localNodeRequestPayloadSchema.parse({ method, parameters }),
      ).toEqual({ method, parameters });
      expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
      expect(input.safeParse({ ...parameters, actorId: "x" }).success).toBe(
        false,
      );
    });
    expect(agentExposureOf("mcp.servers.change.confirm").access).toBe(
      "human-only",
    );
  });

  it("takes a stdio command by absolute path, or an https or loopback http address", () => {
    [
      stdio,
      http,
      { ...http, transport: { kind: "http", url: "http://127.0.0.1:8080/" } },
      { ...http, transport: { kind: "http", url: "http://localhost/mcp" } },
      { ...stdio, transport: { ...stdio.transport, args: [] } },
    ].forEach((value) => {
      expect(mcpServerSpecSchema.parse(value)).toEqual(value);
    });
  });

  it("refuses reserved names, relative commands, plain remote http and secrets in an address", () => {
    [
      { ...stdio, name: "maia_worker" },
      { ...stdio, name: "maiadocs" },
      { ...stdio, name: "Docs" },
      { ...stdio, name: "1docs" },
      { ...stdio, name: "d".repeat(33) },
      { ...stdio, transport: { ...stdio.transport, command: "docs-mcp" } },
      {
        ...stdio,
        transport: { ...stdio.transport, args: ["a\nb"] },
      },
      {
        ...stdio,
        transport: {
          ...stdio.transport,
          args: Array.from({ length: 33 }, () => "x"),
        },
      },
      { ...stdio, transport: { ...stdio.transport, env: { key: "v" } } },
      { ...http, transport: { kind: "http", url: "http://mcp.example.com/" } },
      {
        ...http,
        transport: { kind: "http", url: "https://user:pw@mcp.example.com/" },
      },
      {
        ...http,
        transport: { kind: "http", url: "https://mcp.example.com/?key=x" },
      },
      { ...http, transport: { kind: "ftp", url: "ftp://mcp.example.com/" } },
    ].forEach((value) => {
      expect(mcpServerSpecSchema.safeParse(value).success).toBe(false);
    });
  });

  it("names one server per change and bounds the list", () => {
    expect(
      mcpServerChangeSchema.safeParse({ kind: "add", server: stdio }).success,
    ).toBe(true);
    [
      { kind: "remove", name: "docs" },
      { expectedRevision: "0", kind: "remove", name: "docs" },
      { expectedRevision: "1", kind: "remove", name: "*" },
      { kind: "rename", name: "docs" },
    ].forEach((value) => {
      expect(mcpServerChangeSchema.safeParse(value).success).toBe(false);
    });
    expect(
      mcpServersListResultSchema.safeParse({
        items: Array.from({ length: MAX_MCP_SERVERS + 1 }, () => record),
        method: "mcp.servers.list",
      }).success,
    ).toBe(false);
    expect(mcpServersListParametersSchema.safeParse({ limit: 1 }).success).toBe(
      false,
    );
  });

  it("binds a preview to the server at its revision and a confirmation to its receipt", () => {
    [
      { ...preview, current: removed },
      { ...preview, current: { ...record, revision: "2" } },
      { ...preview, expiresAt: at },
      { ...preview, change: { kind: "add", server: stdio } },
    ].forEach((value) => {
      expect(mcpServersChangePreviewResultSchema.safeParse(value).success).toBe(
        false,
      );
    });
    expect(
      mcpServersChangeConfirmResultSchema.safeParse(confirmed("add", record))
        .success,
    ).toBe(true);
    expect(
      mcpServersChangeConfirmResultSchema.safeParse(confirmed("add", removed))
        .success,
    ).toBe(false);
    expect(
      mcpServersChangeConfirmResultSchema.safeParse({
        ...confirmed("remove", removed),
        receipt: {
          ...receiptFor(removed),
          target: { id: "x", type: "mcp_server" },
        },
      }).success,
    ).toBe(false);
    expect(
      mcpServerRecordSchema.safeParse({ ...record, state: "x" }).success,
    ).toBe(false);
  });
});
