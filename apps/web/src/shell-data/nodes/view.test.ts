import { describe, expect, it } from "vitest";

import { LOCAL_SHELL_NODE, type NodeEntry } from "../../connection";
import type { Placement } from "../machines";

import { entryOfKey, optionOf, placementLinesOf } from "./view";

const NODE_B: NodeEntry = {
  key: "remote:node-b",
  label: "node-b",
  live: false,
  reachable: true,
  route: { kind: "shell", target: "remote:node-b" },
};

/** A placement answer with the fields the lines read; the rest as the Node sends them. */
const placement = (fields: {
  readonly id: string;
  readonly ready: boolean;
  readonly reason?: string;
}): Placement => ({
  capacity: { activeSessions: 2, maximumActiveSessions: 8 },
  executor: { accounts: 1, id: fields.id, registered: true },
  login: "signed-in",
  method: "session.placement.show",
  ready: fields.ready,
  ...(fields.reason === undefined ? {} : { reason: fields.reason }),
});

describe("the Node switch's view", () => {
  it("shows a Node without its route, so the frame never learns the transport", () => {
    expect(optionOf(NODE_B)).toStrictEqual({
      key: "remote:node-b",
      label: "node-b",
      reachable: true,
    });
  });

  it("says, per executor, whether the Node has room for one more Session or why not", () => {
    expect(
      placementLinesOf([
        placement({ id: "codex-cli", ready: true }),
        placement({
          id: "claude-code",
          ready: false,
          reason: "No account signed in.",
        }),
        placement({ id: "claude-code", ready: false }),
      ]),
    ).toStrictEqual([
      "Codex CLI: can start here (2 of 8 running)",
      "Claude Code: No account signed in.",
      "Claude Code: cannot start here now",
    ]);
  });

  it("finds a picked Node among the listed ones, the current one too, and nothing for an unknown key", () => {
    expect(entryOfKey("remote:node-b", LOCAL_SHELL_NODE, [NODE_B])).toBe(
      NODE_B,
    );
    expect(entryOfKey("local", LOCAL_SHELL_NODE)).toBe(LOCAL_SHELL_NODE);
    expect(entryOfKey("remote:gone", LOCAL_SHELL_NODE, [NODE_B])).toBe(
      undefined,
    );
  });
});
