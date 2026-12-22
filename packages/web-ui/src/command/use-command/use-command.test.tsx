import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CommandCall } from "../command/index.js";

import { type CommandHandle, useCommand } from "./use-command.js";

/** Renders the hook once and returns the handle it gave that render. */
const rendered = (
  run: (input: string, call: CommandCall) => Promise<string>,
) => {
  const held: { handle?: CommandHandle<string, string> } = {};
  const Probe = () => {
    held.handle = useCommand(run);
    return <p>{held.handle.state.status}</p>;
  };
  const html = renderToStaticMarkup(<Probe />);
  return { handle: held.handle, html };
};

describe("the command hook", () => {
  it("starts idle", () => {
    expect(rendered(() => Promise.resolve("receipt")).html).toBe("<p>idle</p>");
  });

  it("sends one request for a start, and ignores a start while it is in flight", async () => {
    const calls: CommandCall[] = [];
    const { handle } = rendered((_input, call) => {
      calls.push(call);
      return Promise.resolve("receipt");
    });
    handle?.start("first");
    handle?.start("second");
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    expect(calls[0]?.commandId).toMatch(/^command_[0-9a-f]{32}$/u);
  });

  it("gives a start after the request ended a new command ID", async () => {
    const calls: CommandCall[] = [];
    const { handle } = rendered((_input, call) => {
      calls.push(call);
      return Promise.resolve("receipt");
    });
    await vi.waitFor(() => {
      handle?.start("again");
      expect(calls).toHaveLength(2);
    });
    expect(calls[0]?.commandId).not.toBe(calls[1]?.commandId);
  });

  it("sends nothing for a retry before any failure", () => {
    const calls: CommandCall[] = [];
    const { handle } = rendered((_input, call) => {
      calls.push(call);
      return Promise.resolve("receipt");
    });
    handle?.retry();
    expect(calls).toEqual([]);
  });
});
