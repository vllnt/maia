import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { ShellBridge } from "../connection";

import { type HostPage, makeShellPageStore } from "./shell-page";

const NO_CAPABILITIES = {
  nodeService: false,
  nodeServiceInstalled: false,
  pairing: false,
};

/** The shell's answer to the ready report: JSON `null`, as the shell sends it. */
const READY_ANSWER: unknown = JSON.parse("null");

/** A shell without `shell_capabilities` (it rejects, as before desktop ships it) whose Node is ready. */
const fakeShell = () => {
  const calls: string[] = [];
  const bridge: ShellBridge = {
    command: (command) => {
      calls.push(command);
      if (command === "node_lifecycle_status")
        return Promise.resolve({
          instanceId: "instance_one",
          owner: "external",
          pid: 42,
          profile: "default",
          state: "ready",
        });
      if (command === "shell_ready") return Promise.resolve(READY_ANSWER);
      return Promise.reject(new Error(`command ${command} not found`));
    },
    openChannel: () => ({}),
    request: () => Promise.reject(new Error("no Node in this test")),
  };
  return { bridge, calls };
};

/** The store's page once the store made it, with two listeners subscribed. */
const pageOf = (store: ReturnType<typeof makeShellPageStore>) =>
  new Promise<HostPage>((resolve) => {
    const tell = () => {
      const page = store.current();
      if (page !== undefined) resolve(page);
    };
    store.subscribe(tell);
    store.subscribe(tell);
  });

const settle = () => Effect.runPromise(Effect.sleep("20 millis"));

describe("the page of a window a shell hosts", () => {
  it("asks the shell once what it offers, and reads a refusal as nothing offered", async () => {
    const shell = fakeShell();
    const store = makeShellPageStore(Effect.succeed(shell.bridge));
    const page = await pageOf(store);
    await settle();
    expect(page.shell?.capabilities).toEqual(NO_CAPABILITIES);
    expect(shell.calls.filter((call) => call === "shell_capabilities")).toEqual(
      ["shell_capabilities"],
    );
    await page.runtime.dispose();
  });

  it("opens the live reads once the boot screen finds the Node ready", async () => {
    const shell = fakeShell();
    const page = await pageOf(makeShellPageStore(Effect.succeed(shell.bridge)));
    await settle();
    expect(page.connection.status.current()).toBe("signed-in");
    await page.runtime.dispose();
  });

  it("tells the shell once that the page mounted, however often it is asked", async () => {
    const shell = fakeShell();
    const page = await pageOf(makeShellPageStore(Effect.succeed(shell.bridge)));
    const report = page.shell?.reportReady ?? Effect.void;
    await Effect.runPromise(Effect.all([report, report]));
    expect(shell.calls.filter((call) => call === "shell_ready")).toEqual([
      "shell_ready",
    ]);
    await page.runtime.dispose();
  });
});
