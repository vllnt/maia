import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LiveTerminalPane } from "./live-terminal";
import { type TerminalRead, TerminalReaderProvider } from "./terminal-slot";

const paneWith = (read: TerminalRead) =>
  renderToStaticMarkup(
    <TerminalReaderProvider reader={() => read}>
      <LiveTerminalPane sessionId="session_one" />
    </TerminalReaderProvider>,
  );

const READY = {
  output: "$ ls\na b\n",
  refresh: () => {
    // The test reads nothing again.
  },
  status: "ready",
  terminal: { id: "terminal_one", state: "running", workspaceId: "ws_one" },
} as const;

describe("the live Terminal pane", () => {
  it("shows the Node's output and a prompt that takes a line while the terminal runs", () => {
    const markup = paneWith(READY);
    expect(markup).toContain("$ ls\na b\n");
    expect(markup).toMatch(/<input(?![^>]*disabled)[^>]*id="dock-terminal"/u);
    expect(markup).not.toContain("Read-only");
  });

  it("turns the prompt off while the terminal does not run, and says why", () => {
    const markup = paneWith({
      ...READY,
      terminal: { ...READY.terminal, state: "exited" },
    });
    expect(markup).toMatch(/<input[^>]*disabled/u);
    expect(markup).toContain("The terminal is exited, so it takes no input.");
  });

  it("names the CLI line that makes a terminal when the working copy has none", () => {
    expect(paneWith({ status: "none", workspaceId: "ws_one" })).toContain(
      "maia terminal create --workspace ws_one",
    );
  });

  it("outside the live shell, says it cannot read and names the CLI line", () => {
    const markup = renderToStaticMarkup(
      <LiveTerminalPane sessionId="session_one" />,
    );
    expect(markup).toContain("not connected to a Node");
    expect(markup).toContain("maia terminal list --workspace");
  });
});
