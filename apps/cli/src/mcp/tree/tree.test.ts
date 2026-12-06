import assert from "node:assert/strict";
import test from "node:test";

import { MCP_TREE } from "./tree.js";

void test("each MCP server change goes through a preview and a confirmation, and the list reads only", () => {
  assert.deepEqual(
    MCP_TREE.leaves
      .slice(1)
      .map(([usage, , operations]) => [
        usage.split(" ").slice(0, 3).join(" "),
        operations,
      ]),
    [
      ["mcp server list", "mcp.servers.list"],
      [
        "mcp server add",
        ["mcp.servers.change.preview", "mcp.servers.change.confirm"],
      ],
      [
        "mcp server remove",
        ["mcp.servers.change.preview", "mcp.servers.change.confirm"],
      ],
    ],
  );
});
