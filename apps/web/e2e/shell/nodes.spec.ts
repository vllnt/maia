import {
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_SESSION_HEADER,
} from "@maiaos/protocol";
import { expect, type Page, test } from "@playwright/test";

import { remoteNodeRecord } from "../../src/testing/remote-node-fixtures.ts";
import { stopSession } from "../node.ts";

import {
  composer,
  inProject,
  openRail,
  sidebar,
  signIn,
  stackOf,
  whenHydrated,
} from "./shell.ts";

/**
 * The one UI in a shell that reaches more than one Node (D-381): the page
 * runs as a shell's window (the mark a shell sets, and a bridge that
 * answers its commands), so it lists the Nodes the local Node registered
 * and opens each through the bridge with its own target. The bridge here
 * sends every request to the run's test Node with the tab's sign-in: the
 * local Node and `node-b`, a stand-in for a second Node, answer from it;
 * `node-c` answers as a remote Node the shell cannot reach. Each request
 * the page sends lands in `__shellSent` with the Node it named.
 */
const REGISTRY = {
  method: "node.remote.list",
  nodes: [
    remoteNodeRecord("node-b", "ready"),
    remoteNodeRecord("node-c", "ready"),
  ],
};

type Sent = { readonly method: string; readonly target: string };

type ShellSetup = {
  readonly header: string;
  readonly path: string;
  readonly registry: typeof REGISTRY;
  readonly sessionKey: string;
};

/** Runs in the page before its own scripts: the shell's mark and bridge. */
const installShell = ({ header, path, registry, sessionKey }: ShellSetup) => {
  const sent: Sent[] = [];
  Reflect.set(globalThis, "__shellSent", sent);
  const field = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? Reflect.get(value, key)
      : undefined;
  const forward = async (envelope: unknown): Promise<unknown> => {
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
    return response.json();
  };
  const nodeRequest = async (parameters: unknown): Promise<unknown> => {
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
    if (target === undefined && method === "node.remote.list")
      return {
        correlationId: field(envelope, "messageId"),
        kind: "response",
        messageId: "response_shell_e2e",
        payload: { ok: true, result: registry },
        protocolVersion: field(envelope, "protocolVersion"),
      };
    return forward(envelope);
  };
  const invoke = async (command: string, parameters: unknown) => {
    if (command === "node_request") return nodeRequest(parameters);
    if (command === "node_lifecycle_status")
      return {
        instanceId: "instance_shell_e2e",
        owner: "external",
        pid: 1,
        profile: "default",
        state: "ready",
      };
    // The shell answers the ready report with JSON `null`.
    if (command === "desktop_ready") return JSON.parse("null") as unknown;
    if (command === "node_cancel") return false;
    throw new Error(`command ${command} not found`);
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

/** Signs the tab in, then loads `url` as a shell's window over that sign-in. */
const openAsShell = async (page: Page, url: string) => {
  await signIn(page);
  await page.addInitScript(installShell, {
    header: NODE_API_PANEL_SESSION_HEADER,
    path: NODE_API_PANEL_OPERATION_PATH,
    registry: REGISTRY,
    sessionKey: "maia.panel.session",
  });
  await page.goto(url);
  await whenHydrated(page);
};

const sentOf = (page: Page) =>
  page.evaluate(() => {
    const sent: unknown = Reflect.get(globalThis, "__shellSent");
    return Array.isArray(sent) ? (sent as Sent[]) : [];
  });

/** The rail's Node field; below 768 px the rail is a drawer. */
const railNode = async (page: Page) => {
  await openRail(page);
  return sidebar(page).getByLabel("Node", { exact: true });
};

const newSession = (page: Page) =>
  page.getByRole("region", { name: "New Session" });

const POLLED = /This Node sends no live changes here/u;

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

test.describe(
  "a shell that reaches more than one Node",
  { tag: "@flow:node-switch" },
  () => {
    test("switches the page to Node B, reads its Sessions through it and says it polls", async ({
      page,
    }) => {
      await openAsShell(page, await inProject("web"));
      const field = await railNode(page);
      await expect(field).toHaveValue("local");
      await expect(field.locator("option")).toHaveText([
        "This machine",
        "node-b",
        "node-c",
      ]);
      await expect(sidebar(page).getByText(POLLED)).toHaveCount(0);
      await field.selectOption("remote:node-b");
      await expect(page).toHaveURL(/\/preview\/w\/[^/?]+$/u);
      const picked = await railNode(page);
      await expect(picked).toHaveValue("remote:node-b");
      await expect(sidebar(page).getByText(POLLED)).toBeVisible();
      await expect
        .poll(async () => {
          const sent = await sentOf(page);
          return sent.filter(
            ({ method, target }) =>
              target === "remote:node-b" && method === "session.list",
          );
        })
        .not.toHaveLength(0);
      // The Node field lists what this machine's Node registered, so it
      // reads the same Nodes after the switch. Node B's own reads (its
      // picker asks Node B which machines Node B places on) go to Node B.
      await expect(picked.locator("option")).toHaveText([
        "This machine",
        "node-b",
        "node-c",
      ]);
      const listed = await sentOf(page);
      expect(
        listed.filter(
          ({ method, target }) =>
            method === "node.remote.list" && target === "local",
        ),
      ).not.toHaveLength(0);
    });

    test("starts a Session on the Node picked in New Session", async ({
      page,
    }) => {
      await openAsShell(page, await inProject("web", "/new"));
      const field = newSession(page).getByLabel("Node", { exact: true });
      await expect(field).toHaveValue("local");
      await field.selectOption("remote:node-b");
      await expect(page).toHaveURL(/\/preview\/w\/[^/?]+\/new$/u);
      await expect(
        newSession(page).getByLabel("Node", { exact: true }),
      ).toHaveValue("remote:node-b");
      await expect(newSession(page).getByText(POLLED)).toBeVisible();
      await expect(
        newSession(page)
          .getByRole("list", { name: "Placement on this Node" })
          .or(newSession(page).getByText(/did not answer|does not offer/u)),
      ).toBeVisible();
      await newSession(page).getByRole("link").first().click();
      await expect(page).toHaveURL(/\/s\/new$/u);
      const message = composer(page);
      await message.fill("A first turn on Node B");
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, {
        timeout: 30_000,
      });
      const sessionId = new URL(page.url()).pathname.split("/").at(-1);
      if (sessionId !== undefined) started.push(sessionId);
      const sent = await sentOf(page);
      const writes = sent.filter(({ method }) =>
        ["session.create", "session.start", "turn.send"].includes(method),
      );
      expect(writes.map(({ method }) => method)).toStrictEqual([
        "session.create",
        "session.start",
        "turn.send",
      ]);
      expect(new Set(writes.map(({ target }) => target))).toStrictEqual(
        new Set(["remote:node-b"]),
      );
    });

    test("shows a Node the shell cannot reach as offline, and switches back", async ({
      page,
    }) => {
      await openAsShell(page, await inProject("web"));
      const picker = await railNode(page);
      await picker.selectOption("remote:node-c");
      await expect(
        page.getByText("The Node did not answer. Check that it is running."),
      ).toBeVisible();
      const node = await railNode(page);
      await expect(node).toHaveValue("remote:node-c");
      await node.selectOption("local");
      await expect(await railNode(page)).toHaveValue("local");
      await expect(
        page.getByText("The Node did not answer. Check that it is running."),
      ).toHaveCount(0);
    });
  },
);
