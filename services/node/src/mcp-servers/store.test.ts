import type { DatabaseSync } from "node:sqlite";

import type {
  McpServerChange,
  McpServersChangeConfirmResult,
  McpServersChangePreviewResult,
} from "@maiaos/protocol";
import { beforeEach, describe, expect, it } from "vitest";

import { listAggregateEvents } from "../events/index.js";
import { NodeRuntimeError } from "../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../testing/database/index.js";

import type { McpServersRequest } from "./contract.js";
import { activeServersNamed } from "./record.js";
import { executeMcpServersStoreRequest } from "./store.js";

const actorId = "actor_local_user";
const server = {
  name: "echo",
  transport: { args: ["--quiet"], command: "/usr/bin/true", kind: "stdio" },
} as const;
let clock = 0;
let commands = 0;
const tick = (): string =>
  new Date(
    Date.parse("2026-12-06T09:00:00.000Z") + ++clock * 1000,
  ).toISOString();
const nextCommand = (): string => `command_mcp_${String(++commands)}`;
const proofKey = new Uint8Array(32).fill(7);

const run = (
  database: DatabaseSync,
  request: McpServersRequest,
  input: { readonly actor?: string; readonly now?: string } = {},
) =>
  executeMcpServersStoreRequest(
    {
      actorId: input.actor ?? actorId,
      database,
      proofKey,
      sampleNow: () => input.now ?? tick(),
    },
    request,
  );

const preview = (
  database: DatabaseSync,
  change: McpServerChange,
): McpServersChangePreviewResult => {
  const result = run(database, {
    method: "mcp.servers.change.preview",
    parameters: { change, commandId: nextCommand() },
  });
  if (result.method !== "mcp.servers.change.preview")
    throw new Error("preview");
  return result;
};

const confirmOf = (
  database: DatabaseSync,
  shown: McpServersChangePreviewResult,
  input: {
    readonly actor?: string;
    readonly inputDigest?: string;
    readonly now?: string;
  } = {},
): McpServersChangeConfirmResult => {
  const result = run(
    database,
    {
      method: "mcp.servers.change.confirm",
      parameters: {
        change: shown.change,
        commandId: shown.commandId,
        inputDigest: input.inputDigest ?? shown.inputDigest,
        proof: shown.proof,
      },
    },
    input,
  );
  if (result.method !== "mcp.servers.change.confirm")
    throw new Error("confirm");
  return result;
};

const change = (database: DatabaseSync, input: McpServerChange) =>
  confirmOf(database, preview(database, input));

const refused = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error.message;
    throw error;
  }
  return "";
};

const list = (database: DatabaseSync) => {
  const result = run(database, { method: "mcp.servers.list", parameters: {} });
  if (result.method !== "mcp.servers.list") throw new Error("list");
  return result.items.map((item) => `${item.name}@${item.revision}`);
};

let database: DatabaseSync;
beforeEach(() => {
  database = makeSessionTestDatabase();
});

describe("MCP server store", () => {
  it("adds a server through preview, confirm and a receipt that names it", () => {
    const shown = preview(database, { kind: "add", server });
    expect(shown.current).toBeUndefined();
    expect(list(database)).toEqual([]);
    const added = confirmOf(database, shown);
    expect(added).toMatchObject({
      delivery: "new",
      kind: "add",
      server: { name: "echo", revision: "1", state: "active" },
    });
    expect(added.receipt).toMatchObject({
      method: "mcp.servers.change.confirm",
      target: { id: "echo", type: "mcp_server" },
    });
    expect(list(database)).toEqual(["echo@1"]);
  });

  it("replays an exact retry as the same receipt", () => {
    const shown = preview(database, { kind: "add", server });
    const first = confirmOf(database, shown);
    const again = confirmOf(database, shown);
    expect(again.delivery).toBe("duplicate");
    expect(again.receipt.receiptId).toBe(first.receipt.receiptId);
  });

  it("refuses a wrong digest, another actor, an early or expired confirmation, and changes nothing", () => {
    const shown = preview(database, { kind: "add", server });
    const later = (offsetMs: number) =>
      new Date(Date.parse(shown.issuedAt) + offsetMs).toISOString();
    expect(
      refused(() =>
        confirmOf(database, shown, { inputDigest: `sha256:${"0".repeat(64)}` }),
      ),
    ).toContain("no longer matches");
    expect(
      refused(() => confirmOf(database, shown, { actor: "actor_other" })),
    ).toContain("no longer matches");
    expect(
      refused(() => confirmOf(database, shown, { now: later(-1000) })),
    ).toContain("no longer matches");
    expect(
      refused(() => confirmOf(database, shown, { now: later(30_000) })),
    ).toContain("no longer matches");
    expect(list(database)).toEqual([]);
    confirmOf(database, shown, { now: later(1000) });
    expect(list(database)).toEqual(["echo@1"]);
  });

  it("refuses a confirmation without a preview", () => {
    expect(
      refused(() =>
        run(database, {
          method: "mcp.servers.change.confirm",
          parameters: {
            change: { kind: "add", server },
            commandId: nextCommand(),
            inputDigest: `sha256:${"0".repeat(64)}`,
            proof: "p".repeat(43),
          },
        }),
      ),
    ).toContain("no longer matches");
  });

  it("refuses a second server under an active name and a removal of a missing or stale one", () => {
    change(database, { kind: "add", server });
    expect(refused(() => preview(database, { kind: "add", server }))).toContain(
      "already uses that name",
    );
    expect(
      refused(() =>
        preview(database, {
          expectedRevision: "1",
          kind: "remove",
          name: "missing",
        }),
      ),
    ).toContain("not active at that revision");
    expect(
      refused(() =>
        preview(database, {
          expectedRevision: "2",
          kind: "remove",
          name: "echo",
        }),
      ),
    ).toContain("not active at that revision");
  });

  it("removes a server with a receipt, keeps its row, and revives the name at the next revision", () => {
    change(database, { kind: "add", server });
    const shown = preview(database, {
      expectedRevision: "1",
      kind: "remove",
      name: "echo",
    });
    expect(shown.current).toMatchObject({ name: "echo", revision: "1" });
    const removed = confirmOf(database, shown);
    expect(removed).toMatchObject({
      kind: "remove",
      server: { revision: "2", state: "removed" },
    });
    expect(removed.receipt.target).toEqual({ id: "echo", type: "mcp_server" });
    expect(list(database)).toEqual([]);
    expect(activeServersNamed(database, ["echo"])).toEqual([]);
    change(database, {
      kind: "add",
      server: {
        name: "echo",
        transport: { kind: "http", url: "https://tools.example/mcp" },
      },
    });
    expect(list(database)).toEqual(["echo@3"]);
    expect(activeServersNamed(database, ["echo", "gone"])).toMatchObject([
      { transport: { kind: "http", url: "https://tools.example/mcp" } },
    ]);
    expect(
      listAggregateEvents(database, {
        afterAggregateSequence: "0",
        aggregateId: "echo",
        aggregateType: "mcp_server",
        limit: 10,
      }).map((event) => event.eventType),
    ).toEqual(["mcp-server.added", "mcp-server.removed", "mcp-server.added"]);
  });

  it("refuses a different change under a command ID already previewed", () => {
    const commandId = nextCommand();
    run(database, {
      method: "mcp.servers.change.preview",
      parameters: { change: { kind: "add", server }, commandId },
    });
    expect(
      refused(() =>
        run(database, {
          method: "mcp.servers.change.preview",
          parameters: {
            change: { kind: "add", server: { ...server, name: "other" } },
            commandId,
          },
        }),
      ),
    ).toContain("different MCP server change");
  });
});
