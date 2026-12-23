import {
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_SESSION_HEADER,
} from "@maiaos/protocol";
import type { Page } from "@playwright/test";

import { remoteNodeRecord } from "../../../src/testing/remote-node-fixtures.ts";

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
 * every update command lands in `__shellUpdates`. With `secretEntry`, the
 * shell says it takes a secret's value and answers `secret.set.*` for the
 * local Node itself (`secretStoreFor`), where the Desktop's bridge
 * sends them to its own machine's Node with the operator's credential.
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

/**
 * Runs in the page first: `__shellForward` sends one envelope to the run's
 * Node with the tab's sign-in, and hands a secret's set to `__shellOperator`
 * when the shell takes a secret's value.
 */
const installForward = ({ header, path, sessionKey }: Front) => {
  Reflect.set(globalThis, "__shellForward", async (envelope: unknown) => {
    const payload: unknown = Reflect.get(envelope as object, "payload");
    const method = String(Reflect.get(payload as object, "method"));
    const operator: unknown = Reflect.get(globalThis, "__shellOperator");
    if (method.startsWith("secret.set.") && typeof operator === "function")
      return Reflect.apply(operator, undefined, [envelope]) as unknown;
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

type ShellNodeRequest = {
  readonly envelope: {
    readonly payload: {
      readonly method: string;
      readonly parameters?: { readonly hostHealth?: "pressure" | true };
    };
  };
  readonly target?: string;
};

/** Records each request, serves the local registry and forwards operations for reachable Nodes. */
const installNodeRequest = (silentHealth: boolean) => {
  const sent: Sent[] = [];
  Reflect.set(globalThis, "__shellSent", sent);
  const request = async ({ envelope, target }: ShellNodeRequest) => {
    const { method, parameters } = envelope.payload;
    const detailed =
      method === "node.status" && parameters?.hostHealth !== undefined;
    sent.push({ method, target: target ?? "local" });
    if (target === "remote:node-c") {
      if (silentHealth && detailed)
        return new Promise(() => {
          /* Wait for the read deadline. */
        });
      const reason = "node_unreachable";
      throw Object.assign(new Error("unreachable"), { reason });
    }
    const listed = target === undefined && method === "node.remote.list";
    const next: unknown = Reflect.get(
      globalThis,
      listed ? "__shellList" : "__shellForward",
    );
    if (typeof next !== "function") return;
    const answer: unknown = await Reflect.apply(next, undefined, [envelope]);
    const health: unknown = Reflect.get(globalThis, "__shellRemoteHealth");
    if (target === "remote:node-b" && detailed && typeof health === "function")
      return Reflect.apply(health, undefined, [answer]) as unknown;
    return answer;
  };
  Reflect.set(globalThis, "__shellNodeRequest", request);
};

const withRemoteHealth = (read: () => unknown) => (response: unknown) => {
  if (
    typeof response !== "object" ||
    response === null ||
    !("payload" in response)
  )
    return response;
  const { payload } = response;
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("ok" in payload) ||
    payload.ok !== true ||
    !("result" in payload) ||
    typeof payload.result !== "object" ||
    payload.result === null
  )
    return response;
  return {
    ...response,
    payload: { ok: true, result: { ...payload.result, hostHealth: read() } },
  };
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

/** The app a shell reports in its capabilities: its channel, version and build commit. */
export type ShellApp = {
  readonly buildCommit: string;
  readonly channel: "dev" | "nightly" | "stable";
  readonly version: string;
};

/** What the shell offers: its app, a folder chooser's pick, a secret's entry and a ready update. */
type ShellOptions = {
  readonly app?: ShellApp;
  readonly folder?: string;
  readonly remoteHealth?: () => unknown;
  readonly secretEntry?: boolean;
  readonly silentHealth?: boolean;
  readonly update?: ReadyUpdate;
};

/** The shell's capabilities record, when it offers a folder chooser, takes a secret's value or names its app. */
const capabilitiesOf = (
  folder?: string,
  secretEntry?: boolean,
  app?: ShellApp,
) =>
  folder === undefined && secretEntry !== true && app === undefined
    ? {}
    : {
        ["shell_capabilities"]: {
          ...app,
          folderPicker: folder !== undefined,
          nodeService: false,
          nodeServiceInstalled: false,
          schemaVersion: "maia.shell/capabilities/v1",
          secretEntry: secretEntry === true,
        },
      };

/** What the shell answers to each command but a Node request; with `folder`, its folder chooser picks that folder. */
const answersOf = ({
  app,
  folder,
  secretEntry,
  update,
}: ShellOptions): Readonly<Record<string, unknown>> => ({
  ...capabilitiesOf(folder, secretEntry, app),
  ...updateAnswersOf(update),
  ["node_cancel"]: false,
  ["node_lifecycle_status"]: {
    instanceId: "instance_shell_e2e",
    owner: "external",
    pid: 1,
    profile: "default",
    state: "ready",
  },
  // The shell answers the ready report with JSON `null`.
  ["shell_ready"]: JSON.parse("null") as unknown,
  ...(folder === undefined ? {} : { ["folder_pick"]: { path: folder } }),
});

type SecretEnvelope = {
  readonly messageId: string;
  readonly payload: {
    readonly method: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  };
  readonly protocolVersion: string;
};

const STAND_IN_DIGEST = `sha256:${"c".repeat(64)}`;

/** The receipt a Node with a secret store gives a set. */
const secretReceiptOf = (name: unknown, commandId: unknown, at: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "1",
  method: "secret.set.confirm",
  receiptId: "receipt_shell_e2e",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: name, type: "secret" },
  updatedAt: at,
});

/** The result a Node with a secret store gives one `secret.set.*` request. */
const secretResultOf = (
  method: string,
  { commandId, header, name, origin }: Readonly<Record<string, unknown>>,
) => {
  const at = new Date().toISOString();
  const binding = { header: header ?? "authorization", name, origin };
  return method === "secret.set.preview"
    ? {
        ...binding,
        actorId: "actor_local_user",
        expectedRevision: "0",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        inputDigest: STAND_IN_DIGEST,
        issuedAt: at,
        method,
      }
    : {
        ...binding,
        commandId,
        delivery: "new",
        inputDigest: STAND_IN_DIGEST,
        method,
        receipt: secretReceiptOf(name, commandId, at),
      };
};

/** What each page's `secret.set.*` requests carried, the value's length in its place. */
const secretRequests = new WeakMap<Page, Record<string, unknown>[]>();

/**
 * The shell's `__shellOperator` when it takes a secret's value: it answers
 * `secret.set.*` for the local Node as a Node with a working secret store
 * does (a test host's Node has none: no Keychain, no `systemd-creds`), and
 * keeps what each request carried but the value itself.
 */
const secretStoreFor =
  (page: Page) =>
  ({ messageId, payload, protocolVersion }: SecretEnvelope) => {
    const { secretValue, ...shown } = payload.parameters;
    const seen = secretRequests.get(page) ?? [];
    secretRequests.set(page, [
      ...seen,
      {
        method: payload.method,
        ...shown,
        valueLength: typeof secretValue === "string" ? secretValue.length : 0,
      },
    ]);
    return {
      correlationId: messageId,
      kind: "response",
      messageId: `response_${messageId}`,
      payload: { ok: true, result: secretResultOf(payload.method, shown) },
      protocolVersion,
    };
  };

/** What each `secret.set.*` request carried to the shell, the value's length in its place. */
export const secretRequestsOf = (page: Page) => secretRequests.get(page) ?? [];

/** Signs the tab in, then loads `url` as a shell's window over that sign-in. */
export const openAsShell = async (
  page: Page,
  url: string,
  options: ShellOptions = {},
) => {
  await signIn(page);
  if (options.secretEntry === true)
    await page.exposeFunction("__shellOperator", secretStoreFor(page));
  if (options.remoteHealth !== undefined)
    await page.exposeFunction(
      "__shellRemoteHealth",
      withRemoteHealth(options.remoteHealth),
    );
  await page.addInitScript(installForward, {
    header: NODE_API_PANEL_SESSION_HEADER,
    path: NODE_API_PANEL_OPERATION_PATH,
    sessionKey: "maia.panel.session",
  });
  await page.addInitScript(installRegistry, REGISTRY);
  await page.addInitScript(installNodeRequest, options.silentHealth === true);
  await page.addInitScript(installBridge, answersOf(options));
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
