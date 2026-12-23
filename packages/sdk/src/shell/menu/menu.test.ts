import assert from "node:assert/strict";
import test from "node:test";

import { MaiaClientError } from "../../request/index.js";

import {
  bindShellMenu,
  type ShellMenuBridge,
  type ShellMenuChannelOpener,
  type ShellMenuInvoke,
  type ShellMenus,
} from "./menu.js";

const MENUS: ShellMenus = {
  app: [{ id: "about", keys: [], label: "About Maia" }],
  file: [{ id: "new-session", keys: ["N"], label: "New Session" }],
  go: [{ id: "go-back", keys: ["Mod", "["], label: "Back" }],
  help: [],
  view: [{ id: "launcher", keys: ["Mod", "K"], label: "Open the launcher" }],
};

/** A shell that answers `answer`, the commands it got, and a channel the test sends clicks on. */
const standIn = (answer: () => Promise<unknown>) => {
  const sent: unknown[][] = [];
  const channel: { send?: (event: unknown) => void } = {};
  const openChannel: ShellMenuChannelOpener = (onEvent) => {
    channel.send = onEvent;
    return "the-channel";
  };
  const invoke: ShellMenuInvoke = (...sentArguments) => {
    sent.push(sentArguments);
    return answer();
  };
  const bridge: ShellMenuBridge = { invoke, openChannel };
  return { bridge, channel, sent };
};

void test("a bind sends the menus and its channel to shell_menu_bind, and each click runs its command", async () => {
  const shell = standIn(() => Promise.resolve({}));
  const ran: string[] = [];
  await bindShellMenu(shell.bridge, MENUS, (id) => {
    ran.push(id);
  });
  assert.deepEqual(shell.sent, [
    ["shell_menu_bind", { clicks: "the-channel", menus: MENUS }],
  ]);
  shell.channel.send?.({ command: "new-session" });
  shell.channel.send?.({ command: "go-back" });
  assert.deepEqual(ran, ["new-session", "go-back"]);
});

void test("a click that names no command id runs nothing", async () => {
  const shell = standIn(() => Promise.resolve({}));
  const ran: string[] = [];
  await bindShellMenu(shell.bridge, MENUS, (id) => {
    ran.push(id);
  });
  [
    undefined,
    {},
    { command: "" },
    { command: "New Session" },
    { command: "page:new-session" },
    { command: 7 },
  ].forEach((event) => shell.channel.send?.(event));
  assert.deepEqual(ran, []);
});

void test("a refused bind rejects with the SDK's error", async () => {
  const shell = standIn(() =>
    Promise.reject(
      Object.assign(new Error("The shell menu refused the page's commands."), {
        reason: "bounds_exceeded",
      }),
    ),
  );
  await assert.rejects(
    bindShellMenu(shell.bridge, MENUS, () => {
      // A refused bind runs nothing.
    }),
    MaiaClientError,
  );
});
