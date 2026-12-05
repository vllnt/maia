import { describe, expect, it } from "vitest";

import { answerOf, messageBridgeOf } from "./message-bridge";

/** A window whose shell registered the message handler, answering each post with `reply`. */
const windowAnswering = (reply: (body: unknown) => unknown) => {
  const posted: unknown[] = [];
  const window = {
    ["__MAIA_SHELL__"]: {},
    webkit: {
      messageHandlers: {
        maiaShell: {
          postMessage: (body: unknown) => {
            posted.push(body);
            return Promise.resolve(reply(body));
          },
        },
      },
    },
  };
  return { posted, window };
};

const rejection = (call: Promise<unknown>) =>
  call.then(
    () => "resolved",
    (error: unknown) => error,
  );

describe("the bridge over a native message handler", () => {
  it("posts each command with its parameters and resolves with the shell's value", async () => {
    const shell = windowAnswering(() => ({
      ok: true,
      value: { state: "detecting" },
    }));
    const bridge = messageBridgeOf(shell.window);
    await expect(bridge.command("node_lifecycle_status")).resolves.toEqual({
      state: "detecting",
    });
    await expect(
      bridge.request("node_cancel", { requestId: "renderer_1" }),
    ).resolves.toEqual({ state: "detecting" });
    expect(shell.posted).toEqual([
      { command: "node_lifecycle_status", parameters: {} },
      { command: "node_cancel", parameters: { requestId: "renderer_1" } },
    ]);
  });

  it("rejects with the shell's typed refusal, which the SDK reads by its reason", async () => {
    const refusal = { message: "No pairing.", reason: "credential_invalid" };
    const shell = windowAnswering(() => ({ error: refusal, ok: false }));
    await expect(
      rejection(messageBridgeOf(shell.window).command("node_request")),
    ).resolves.toMatchObject(refusal);
  });

  it("rejects an answer it cannot read, and every command of a window without the handler", async () => {
    const unreadable = { message: "The shell's answer was unreadable." };
    await expect(rejection(answerOf("ok"))).resolves.toMatchObject(unreadable);
    await expect(rejection(answerOf({ ok: "yes" }))).resolves.toMatchObject(
      unreadable,
    );
    await expect(
      rejection(
        messageBridgeOf({ ["__MAIA_SHELL__"]: {} }).command("shell_ready"),
      ),
    ).resolves.toMatchObject(unreadable);
  });
});
