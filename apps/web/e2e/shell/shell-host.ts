import {
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_SESSION_HEADER,
} from "@maiaos/protocol";
import type { Page } from "@playwright/test";

import { remoteNodeRecord } from "../../src/testing/remote-node-fixtures.ts";

import { signIn, whenHydrated } from "./shell.ts";

/**
 * The page as a shell's window (D-381): the mark a shell sets, and a bridge
 * that answers its commands. The bridge sends every request to the run's
 * test Node with the tab's sign-in: the local Node and `node-b`, a stand-in
 * for a second Node, answer from it; `node-c` answers as a remote Node the
 * shell cannot reach. Each request the page sends lands in `__shellSent`
 * with the Node it named. With `folder`, the shell offers its folder
 * chooser (`folder_pick`), which answers that folder as the person's pick.
 * With `update`, the shell holds that native update ready and answers an
 * apply with its outcome, or refuses it when the outcome is `refused`;
 * every update command lands in `__shellUpdates`.
 */
export const REGISTRY = {
  method: "node.remote.list",
  nodes: [
    remoteNodeRecord("node-b", "ready"),
    remoteNodeRecord("node-c", "ready"),
  ],
};

export type Sent = { readonly method: string; readonly target: string };

/** What the page's Node requests reach: the run's front, with the tab's sign-in. */
type Front = {
  readonly header: string;
  readonly path: string;
  readonly sessionKey: string;
};

/** Runs in the page first: `__shellForward` sends one envelope to the run's Node with the tab's sign-in. */
const installForward = ({ header, path, sessionKey }: Front) => {
  Reflect.set(globalThis, "__shellForward", async (envelope: unknown) => {
    const session = sessionStorage.getItem(sessionKey);
    const response = await fetch(path, {
      body: JSON.stringify(envelope),
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        ...(session === null ? {} : { [header]: session }),
      },
      method: "POST",
    });
    const answer: unknown = await response.json();
    return answer;
  });
};

/** Runs in the page first too: `__shellList` answers `node.remote.list` for the local Node with `registry`. */
const installRegistry = (registry: typeof REGISTRY) => {
  Reflect.set(globalThis, "__shellList", (envelope: unknown) => {
    const field = (key: string): unknown =>
      typeof envelope === "object" && envelope !== null
        ? Reflect.get(envelope, key)
        : undefined;
    return {
      correlationId: field("messageId"),
      kind: "response",
      messageId: "response_shell_e2e",
      payload: { ok: true, result: registry },
      protocolVersion: field("protocolVersion"),
    };
  });
};

/**
 * Runs in the page next: `__shellNodeRequest` records each request with
 * the Node it named in `__shellSent`, refuses `node-c` as unreachable,
 * answers the local Node's list itself and forwards every other request.
 */
const installNodeRequest = () => {
  const sent: Sent[] = [];
  Reflect.set(globalThis, "__shellSent", sent);
  const field = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? Reflect.get(value, key)
      : undefined;
  Reflect.set(globalThis, "__shellNodeRequest", (parameters: unknown) => {
    const envelope = field(parameters, "envelope");
    const method = String(field(field(envelope, "payload"), "method"));
    const target = field(parameters, "target");
    sent.push({
      method,
      target: typeof target === "string" ? target : "local",
    });
    if (target === "remote:node-c")
      throw Object.assign(new Error("unreachable"), {
        reason: "node_unreachable",
      });
    const listed = target === undefined && method === "node.remote.list";
    const next: unknown = Reflect.get(
      globalThis,
      listed ? "__shellList" : "__shellForward",
    );
    return typeof next === "function"
      ? (Reflect.apply(next, undefined, [envelope]) as unknown)
      : undefined;
  });
};

/** Runs in the page last: the shell's mark and `invoke`, which answers each command from `answers` or sends a Node request. */
const installBridge = (answers: Readonly<Record<string, unknown>>) => {
  const updates: unknown[] = [];
  Reflect.set(globalThis, "__shellUpdates", updates);
  const invoke = (command: string, parameters: unknown): Promise<unknown> => {
    const request: unknown = Reflect.get(globalThis, "__shellNodeRequest");
    if (command === "node_request" && typeof request === "function") {
      const answer: unknown = Reflect.apply(request, undefined, [parameters]);
      return Promise.resolve(answer);
    }
    if (command === "shell_update_apply" || command === "page_busy_set")
      updates.push([command, parameters]);
    if (answers[command] === "refused")
      return Promise.reject(
        Object.assign(new Error("refused"), { reason: "transport_failed" }),
      );
    if (Object.hasOwn(answers, command))
      return Promise.resolve(answers[command]);
    return Promise.reject(new Error(`command ${command} not found`));
  };
  const callbacks = { next: 0 };
  Reflect.set(globalThis, "__TAURI_INTERNALS__", {
    invoke,
    transformCallback: () => {
      callbacks.next += 1;
      return callbacks.next;
    },
  });
};

/** A native update the shell holds ready, and what it answers an apply. */
export type ReadyUpdate = {
  readonly applied: "refused" | "restarting" | "waiting_for_idle";
  readonly version: string;
};

/** The update commands' answers, when the shell holds `update` ready. */
const updateAnswersOf = (update?: ReadyUpdate) =>
  update === undefined
    ? {}
    : {
        ["page_busy_set"]: JSON.parse("null") as unknown,
        ["shell_update_apply"]:
          update.applied === "refused"
            ? "refused"
            : { outcome: update.applied },
        ["shell_update_status"]: {
          bundleVersion: "0.0.0",
          nativeUpdate: { ready: true, version: update.version },
        },
      };

/** What the shell answers to each command but a Node request; with `folder`, its folder chooser picks that folder. */
const answersOf = (
  folder?: string,
  update?: ReadyUpdate,
): Readonly<Record<string, unknown>> => ({
  ...updateAnswersOf(update),
  // The shell answers the ready report with JSON `null`.
  ["desktop_ready"]: JSON.parse("null") as unknown,
  ["node_cancel"]: false,
  ["node_lifecycle_status"]: {
    instanceId: "instance_shell_e2e",
    owner: "external",
    pid: 1,
    profile: "default",
    state: "ready",
  },
  ...(folder === undefined
    ? {}
    : {
        ["folder_pick"]: { path: folder },
        ["shell_capabilities"]: {
          folderPicker: true,
          nodeService: false,
          nodeServiceInstalled: false,
          schemaVersion: "maia.desktop-shell/capabilities/v1",
        },
      }),
});

/** Signs the tab in, then loads `url` as a shell's window over that sign-in. */
export const openAsShell = async (
  page: Page,
  url: string,
  {
    folder,
    update,
  }: { readonly folder?: string; readonly update?: ReadyUpdate } = {},
) => {
  await signIn(page);
  await page.addInitScript(installForward, {
    header: NODE_API_PANEL_SESSION_HEADER,
    path: NODE_API_PANEL_OPERATION_PATH,
    sessionKey: "maia.panel.session",
  });
  await page.addInitScript(installRegistry, REGISTRY);
  await page.addInitScript(installNodeRequest);
  await page.addInitScript(installBridge, answersOf(folder, update));
  await page.goto(url);
  await whenHydrated(page);
};

export const sentOf = (page: Page) =>
  page.evaluate(() => {
    const sent: unknown = Reflect.get(globalThis, "__shellSent");
    return Array.isArray(sent) ? (sent as Sent[]) : [];
  });

/** The update commands the page sent the shell, in order. */
export const updatesOf = (page: Page) =>
  page.evaluate(() => {
    const sent: unknown = Reflect.get(globalThis, "__shellUpdates");
    return Array.isArray(sent) ? (sent as unknown[]) : [];
  });
