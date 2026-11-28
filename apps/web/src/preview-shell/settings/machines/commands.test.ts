import { describe, expect, it } from "vitest";

import {
  INSTALL_UNAVAILABLE,
  MOVE,
  PAIR_UNAVAILABLE,
  PAUSE,
  PORTS_UNAVAILABLE,
  REGISTER_UNAVAILABLE,
  REMOTE_USAGE_UNAVAILABLE,
  removeUnavailable,
  SESSION_USAGE_UNAVAILABLE,
} from "./commands";

describe("unavailable machine actions", () => {
  it("says why in plain words, with a CLI line where one exists", () => {
    expect(PAUSE.unavailable.command).toBeUndefined();
    expect(PAUSE.unavailable.reason).toContain("no command for it yet");
    expect(MOVE.unavailable.command).toBe(
      "maia session move <session-id> --to-node <name>",
    );
    expect(removeUnavailable("build-box").unavailable).toMatchObject({
      command: "maia node remove build-box",
      operation: "node.remote.remove.preview/confirm",
    });
    expect(REGISTER_UNAVAILABLE.command).toBe("maia node register <host>");
  });

  it("gives install and pairing the flags the CLI requires, so the line runs as pasted", () => {
    expect(INSTALL_UNAVAILABLE.command).toBe(
      "maia node install <host> --release <maia-node.release.json>",
    );
    expect(PAIR_UNAVAILABLE.command).toBe(
      "maia node pair --role <operator|reader>",
    );
  });

  it("keeps install and pairing behind the passkey step", () => {
    expect(INSTALL_UNAVAILABLE.reason).toContain("passkey check");
    expect(PAIR_UNAVAILABLE.reason).toContain("passkey check");
  });

  it("keeps the Node's operation names out of the words the empty states show", () => {
    const reasons = [
      REMOTE_USAGE_UNAVAILABLE,
      SESSION_USAGE_UNAVAILABLE,
      PORTS_UNAVAILABLE,
    ].map(({ reason }) => reason);
    expect(reasons.join(" ")).not.toMatch(/\b[a-z]+\.[a-z]+\.[a-z]+\b/u);
    expect(PORTS_UNAVAILABLE.reason).toContain("ports apps listen on");
    expect(PORTS_UNAVAILABLE.operation).toBe("port.listen.list");
  });
});
