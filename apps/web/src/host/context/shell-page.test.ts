import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect, Option, SubscriptionRef } from "effect";
import { describe, expect, it } from "vitest";

import { readNode, type ShellBridge } from "../../connection";
import { remoteNodeRecord } from "../../testing/remote-node-fixtures";

import { type HostPage, makeShellPageStore } from "./shell-page";

const NO_CAPABILITIES = {
  channel: "stable",
  folderPicker: false,
  nodeService: false,
  nodeServiceInstalled: false,
  pairing: false,
  secretEntry: false,
};

/** The folder chooser's answer to a cancel, as the shell sends it. */
const CANCELLED: unknown = JSON.parse('{"path":null}');

/** The shell's answer to the ready report: JSON `null`, as the shell sends it. */
const READY_ANSWER: unknown = JSON.parse("null");

/** One Node request the page sent the shell: the operation, and the Node it named (none: the local one). */
type Sent = { readonly method: unknown; readonly target: unknown };

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/** The local Node's registry: one ready Node, one whose install failed, one removed. */
const REGISTRY = {
  method: "node.remote.list",
  nodes: [
    remoteNodeRecord("node-b", "ready"),
    remoteNodeRecord("node-c", "install_failed"),
    remoteNodeRecord("node-d", "removed"),
  ],
};

/**
 * The shell's Node requests: the local Node answers `node.remote.list`,
 * `remote:node-c` is unreachable, and the shell refuses every other
 * request, as it refuses one it does not admit.
 */
const answerRequest =
  (sent: Sent[]) => (parameters: Record<string, unknown>) => {
    const envelope = parameters.envelope;
    const method = fieldOf(fieldOf(envelope, "payload"), "method");
    sent.push({ method, target: parameters.target });
    if (parameters.target === "remote:node-c")
      return Promise.reject(
        Object.assign(new Error("unreachable"), {
          reason: "node_unreachable",
        }),
      );
    if (parameters.target === undefined && method === "node.remote.list")
      return Promise.resolve({
        correlationId: fieldOf(envelope, "messageId"),
        kind: "response",
        messageId: "response_shell_fake",
        payload: { ok: true, result: REGISTRY },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    return Promise.reject(
      Object.assign(new Error("refused"), {
        reason: "request_denied",
      }),
    );
  };

/** What a fake shell answers to a command beyond the boot ones. */
type Answers = Readonly<
  Record<string, (parameters?: Record<string, unknown>) => Promise<unknown>>
>;

/**
 * A shell whose Node is ready, or still starting while `starting.now`
 * holds, or not paired once `paired.now` is false. Without `answers`, it has
 * no `shell_capabilities` (it rejects, as before desktop ships it).
 */
const fakeShell = (
  answers: Answers = {},
  starting?: { readonly now: boolean },
  paired?: { readonly now: boolean },
) => {
  const calls: string[] = [];
  const sent: Sent[] = [];
  const request = answerRequest(sent);
  const bridge: ShellBridge = {
    command: (command, parameters) => {
      calls.push(command);
      if (command === "node_lifecycle_status" && starting?.now === true)
        return Promise.resolve({ profile: "default", state: "starting" });
      if (command === "node_lifecycle_status" && paired?.now === false)
        return Promise.resolve({ reason: "not_paired", state: "unavailable" });
      if (command === "node_lifecycle_status")
        return Promise.resolve({
          instanceId: "instance_one",
          owner: "external",
          pid: 42,
          profile: "default",
          state: "ready",
        });
      if (command === "shell_ready") return Promise.resolve(READY_ANSWER);
      const answer = answers[command];
      if (answer !== undefined) return answer(parameters);
      return Promise.reject(new Error(`command ${command} not found`));
    },
    openChannel: () => ({}),
    projection: "desktop",
    request: (_command: string, parameters: Record<string, unknown>) =>
      request(parameters),
  };
  return { bridge, calls, sent };
};

/** The Node's status through a page's own client: the read a screen sends that Node. */
const readStatus = (page: HostPage) =>
  page.runtime.runPromise(
    Effect.flip(readNode((client, options) => client.status(options))),
  );

/** The Node list a page offers, read through the Node that lists them. */
const listOf = (page: HostPage) =>
  Effect.runPromise(page.nodes?.list ?? Effect.succeed([]));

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

/** Whether the page of a shell carried by `projection` offers a task update. */
const offeredBy = async (projection: ShellBridge["projection"]) => {
  const page = await pageOf(
    makeShellPageStore(Effect.succeed({ ...fakeShell().bridge, projection })),
  );
  await page.runtime.dispose();
  return page.taskUpdates !== false;
};

describe("the page of a window a shell hosts", () => {
  it("asks the shell once what it offers, and reads a refusal as nothing offered", async () => {
    const shell = fakeShell();
    const store = makeShellPageStore(Effect.succeed(shell.bridge));
    const page = await pageOf(store);
    await settle();
    expect(page.shell?.capabilities).toEqual(NO_CAPABILITIES);
    expect(page.connection.status.current()).toBe("signed-in");
    expect(page.ownNode).toBeUndefined();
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

  it("signs a shell that pairs out by forgetting its pairing, and shows the pairing form", async () => {
    const paired = { now: true };
    const shell = fakeShell(
      {
        ["shell_capabilities"]: () =>
          Promise.resolve({
            nodeService: false,
            nodeServiceInstalled: false,
            pairing: true,
            schemaVersion: "maia.shell/capabilities/v1",
          }),
        ["shell_unpair"]: () => {
          paired.now = false;
          return Promise.resolve(READY_ANSWER);
        },
      },
      undefined,
      paired,
    );
    const page = await pageOf(makeShellPageStore(Effect.succeed(shell.bridge)));
    await settle();
    expect(page.ownNode).toBeUndefined();
    expect(page.connection.status.current()).toBe("signed-in");
    await page.runtime.runPromise(page.connection.signOut);
    await settle();
    expect(shell.calls.filter((call) => call === "shell_unpair")).toEqual([
      "shell_unpair",
    ]);
    expect(
      page.shell === undefined
        ? undefined
        : await Effect.runPromise(SubscriptionRef.get(page.shell.boot.state)),
    ).toEqual({ step: "pairing" });
    expect(page.connection.status.current()).toBe("starting");
    await page.runtime.dispose();
  });

  it("leaves a shell that holds its Node's own credential signed in, asking it nothing", async () => {
    const shell = fakeShell({
      ["shell_capabilities"]: () =>
        Promise.resolve({
          nodeService: true,
          nodeServiceInstalled: true,
          schemaVersion: "maia.shell/capabilities/v1",
        }),
    });
    const page = await pageOf(makeShellPageStore(Effect.succeed(shell.bridge)));
    await settle();
    const calls = shell.calls.length;
    expect(await page.runtime.runPromise(page.connection.signOut)).toBe(
      "unconfirmed",
    );
    await settle();
    expect(shell.calls.slice(calls)).not.toContain("shell_unpair");
    expect(page.connection.status.current()).toBe("signed-in");
    await page.runtime.dispose();
  });

  it("opens on the local Node and lists it with every registered Node but a removed one", async () => {
    const shell = fakeShell();
    const page = await pageOf(makeShellPageStore(Effect.succeed(shell.bridge)));
    expect(page.nodes?.current.key).toBe("local");
    const listed = await listOf(page);
    expect(
      listed.map(({ key, live, reachable }) => ({ key, live, reachable })),
    ).toStrictEqual([
      { key: "local", live: true, reachable: true },
      { key: "remote:node-b", live: false, reachable: true },
      { key: "remote:node-c", live: false, reachable: false },
    ]);
    expect(shell.sent).toStrictEqual([
      { method: "node.remote.list", target: undefined },
    ]);
    await page.runtime.dispose();
  });

  it("lists the Nodes only once its own Node is ready, so a Node still starting is not read as offline", async () => {
    const starting = { now: true };
    const shell = fakeShell({}, starting);
    const page = await pageOf(makeShellPageStore(Effect.succeed(shell.bridge)));
    const listed = listOf(page);
    await settle();
    expect(page.connection.status.current()).not.toBe("signed-in");
    expect(shell.sent).toStrictEqual([]);
    starting.now = false;
    expect(await listed).toHaveLength(3);
    expect(shell.sent).toStrictEqual([
      { method: "node.remote.list", target: undefined },
    ]);
    await page.runtime.dispose();
  });

  it("gives a picked Node its own page: its reads name that Node, the list still asks the local one", async () => {
    const shell = fakeShell();
    const store = makeShellPageStore(
      Effect.succeed({ ...shell.bridge, localOperator: true }),
    );
    const local = await pageOf(store);
    const listed = await listOf(local);
    const nodeB = listed.find(({ key }) => key === "remote:node-b");
    let told = 0;
    store.subscribe(() => {
      told += 1;
    });
    await settle();
    const before = told;
    if (nodeB !== undefined) local.nodes?.select(nodeB);
    expect(told).toBeGreaterThan(before);
    const remote = store.current();
    expect(local.ownNode).toBe(true);
    expect(remote?.ownNode).toBeUndefined();
    expect(remote?.nodes?.current.key).toBe("remote:node-b");
    expect(remote?.connection).not.toBe(local.connection);
    expect(remote?.connection.status.current()).toBe("signed-in");
    shell.sent.length = 0;
    if (remote !== undefined) {
      await readStatus(remote);
      // The local Node's read gate holds its list for 2 s: Node B's page shares it.
      expect(await listOf(remote)).toStrictEqual(listed);
    }
    await readStatus(local);
    expect(shell.sent).toStrictEqual([
      { method: "node.status", target: "remote:node-b" },
      { method: "node.status", target: undefined },
    ]);
    local.nodes?.select(listed[0] ?? local.nodes.current);
    expect(store.current()).toBe(local);
    await remote?.runtime.dispose();
    await local.runtime.dispose();
  });

  it("lists a pairing shell's own Nodes, opens on the active one and makes a pick the active one", async () => {
    const active = { id: "node_a" };
    const shell = fakeShell({
      ["shell_capabilities"]: () =>
        Promise.resolve({
          nodeService: false,
          nodeServiceInstalled: false,
          pairing: true,
          schemaVersion: "maia.shell/capabilities/v1",
        }),
      ["shell_node_select"]: (parameters) => {
        active.id = String(parameters?.nodeId);
        return Promise.resolve(READY_ANSWER);
      },
      ["shell_nodes_list"]: () =>
        Promise.resolve(
          ["node_a", "node_b"].map((id) => ({
            active: id === active.id,
            id,
            label: `${id}.example.com`,
          })),
        ),
    });
    const store = makeShellPageStore(Effect.succeed(shell.bridge));
    await pageOf(store);
    await settle();
    const nodeA = store.current();
    expect(nodeA?.nodes?.current.key).toBe("paired:node_a");
    expect(nodeA?.nodes?.pairing).toBeDefined();
    const listed = nodeA === undefined ? [] : await listOf(nodeA);
    expect(listed.map(({ key, live }) => ({ key, live }))).toStrictEqual([
      { key: "paired:node_a", live: true },
      { key: "paired:node_b", live: true },
    ]);
    const nodeB = listed[1];
    if (nodeB !== undefined) nodeA?.nodes?.select(nodeB);
    await settle();
    expect(active.id).toBe("node_b");
    const picked = store.current();
    expect(picked?.nodes?.current.key).toBe("paired:node_b");
    shell.sent.length = 0;
    if (picked !== undefined) await readStatus(picked);
    expect(shell.sent).toStrictEqual([
      { method: "node.status", target: "paired:node_b" },
    ]);
    await picked?.runtime.dispose();
    await nodeA?.runtime.dispose();
  });

  it("opens a Node it pairs, and the next one once it removes the current Node, before either ends", async () => {
    const kept = { active: "node_a", ids: ["node_a"] };
    const unpaired: unknown[] = [];
    const paired = { now: true };
    const shell = fakeShell(
      {
        ["shell_capabilities"]: () =>
          Promise.resolve({
            nodeService: false,
            nodeServiceInstalled: false,
            pairing: true,
            schemaVersion: "maia.shell/capabilities/v1",
          }),
        ["shell_nodes_list"]: () =>
          Promise.resolve(
            kept.ids.map((id) => ({
              active: id === kept.active,
              id,
              label: `${id}.example.com`,
            })),
          ),
        ["shell_pair"]: (parameters) => {
          kept.ids.push("node_b");
          kept.active = "node_b";
          const envelope = parameters?.envelope;
          const asked = fieldOf(fieldOf(envelope, "payload"), "parameters");
          return Promise.resolve({
            correlationId: fieldOf(envelope, "messageId"),
            kind: "response",
            messageId: "response_pair",
            payload: {
              ok: true,
              result: {
                clientId: fieldOf(asked, "clientId"),
                expiresAt: "2027-02-17T10:00:00.000Z",
                method: "node.pairing.redeem",
                pairingId: "pairing_b",
                receiptId: "receipt_b",
                replayed: false,
                role: "operator",
              },
            },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          });
        },
        ["shell_unpair"]: (parameters) => {
          unpaired.push(parameters?.nodeId);
          kept.ids = kept.ids.filter((id) => id !== parameters?.nodeId);
          kept.active = kept.ids[0] ?? "";
          paired.now = kept.ids.length > 0;
          return Promise.resolve(READY_ANSWER);
        },
      },
      undefined,
      paired,
    );
    const store = makeShellPageStore(Effect.succeed(shell.bridge));
    await pageOf(store);
    await settle();
    const nodeA = store.current();
    expect(nodeA?.nodes?.current.key).toBe("paired:node_a");
    const pairing = nodeA?.nodes?.pairing;
    if (pairing !== undefined)
      await Effect.runPromise(
        pairing.pair({
          code: "c".repeat(43),
          origin: "https://node-b.example.com",
        }),
      );
    const nodeB = store.current();
    expect(nodeB?.nodes?.current.key).toBe("paired:node_b");
    const removal = nodeB?.nodes?.pairing;
    if (removal !== undefined) await Effect.runPromise(removal.unpair);
    expect(unpaired).toStrictEqual(["node_b"]);
    const next = store.current();
    expect(next?.nodes?.current.key).toBe("paired:node_a");
    const last = next?.nodes?.pairing;
    if (last !== undefined) await Effect.runPromise(last.unpair);
    expect(unpaired).toStrictEqual(["node_b", "node_a"]);
    expect(store.current()?.nodes?.current.key).toBe("local");
    await nodeB?.runtime.dispose();
    await nodeA?.runtime.dispose();
    await store.current()?.runtime.dispose();
  });

  it("offers no pairing actions where the shell does not pair", async () => {
    const page = await pageOf(
      makeShellPageStore(Effect.succeed(fakeShell().bridge)),
    );
    expect(page.nodes?.pairing).toBeUndefined();
    await page.runtime.dispose();
  });

  it("reads a Node the shell cannot reach as offline, and the local Node still answers", async () => {
    const shell = fakeShell();
    const store = makeShellPageStore(Effect.succeed(shell.bridge));
    const local = await pageOf(store);
    const listed = await listOf(local);
    const nodeC = listed.find(({ key }) => key === "remote:node-c");
    if (nodeC !== undefined) local.nodes?.select(nodeC);
    const unreachable = store.current();
    expect(unreachable?.nodes?.current.key).toBe("remote:node-c");
    expect(
      unreachable === undefined ? undefined : await readStatus(unreachable),
    ).toBe("offline");
    expect(await listOf(local)).toHaveLength(3);
    await unreachable?.runtime.dispose();
    await local.runtime.dispose();
  });

  it("offers the shell's folder chooser on the local Node's page alone", async () => {
    const chosen: unknown[] = [{ path: "/code/web" }, CANCELLED];
    const shell = fakeShell({
      ["folder_pick"]: () => Promise.resolve(chosen.shift() ?? CANCELLED),
      ["shell_capabilities"]: () =>
        Promise.resolve({
          folderPicker: true,
          nodeService: false,
          nodeServiceInstalled: false,
          schemaVersion: "maia.shell/capabilities/v1",
        }),
    });
    const store = makeShellPageStore(Effect.succeed(shell.bridge));
    const local = await pageOf(store);
    const pick = local.pickFolder ?? Effect.die("no chooser");
    expect(await Effect.runPromise(pick)).toStrictEqual(
      Option.some("/code/web"),
    );
    // A cancel is no folder, never a failure.
    expect(await Effect.runPromise(pick)).toStrictEqual(Option.none());
    const listed = await listOf(local);
    const nodeB = listed.find(({ key }) => key === "remote:node-b");
    if (nodeB !== undefined) local.nodes?.select(nodeB);
    // A folder on this machine means nothing to another machine's Node.
    expect(store.current()?.nodes?.current.key).toBe("remote:node-b");
    expect(store.current()?.pickFolder).toBeUndefined();
    await store.current()?.runtime.dispose();
    await local.runtime.dispose();
  });

  it("takes a secret's value on the local Node's page alone, and only where the shell says it hides it", async () => {
    const shell = fakeShell({
      ["shell_capabilities"]: () =>
        Promise.resolve({
          nodeService: false,
          nodeServiceInstalled: false,
          schemaVersion: "maia.shell/capabilities/v1",
          secretEntry: true,
        }),
    });
    const store = makeShellPageStore(Effect.succeed(shell.bridge));
    const local = await pageOf(store);
    expect(local.secretEntry).toBe(true);
    const listed = await listOf(local);
    const nodeB = listed.find(({ key }) => key === "remote:node-b");
    if (nodeB !== undefined) local.nodes?.select(nodeB);
    // A person sets a secret on its Node's own machine (D-356).
    expect(store.current()?.nodes?.current.key).toBe("remote:node-b");
    expect(store.current()?.secretEntry).toBeUndefined();
    await store.current()?.runtime.dispose();
    await local.runtime.dispose();
    const older = await pageOf(
      makeShellPageStore(Effect.succeed(fakeShell().bridge)),
    );
    expect(older.secretEntry).toBeUndefined();
    await older.runtime.dispose();
  });

  it("offers a task update on a shell's pages exactly where the registry projects it to that shell", async () => {
    const registered = MAIA_FEATURE_OPERATIONS.find(
      ({ method }) => method === "board.task.update",
    );
    expect({
      desktop: await offeredBy("desktop"),
      mobile: await offeredBy("mobile"),
    }).toStrictEqual({
      desktop: registered?.projections.desktop !== false,
      mobile: registered?.projections.mobile !== false,
    });
  });

  it("offers no folder chooser when the shell does not, and says so when one is already open", async () => {
    const without = await pageOf(
      makeShellPageStore(Effect.succeed(fakeShell().bridge)),
    );
    expect(without.pickFolder).toBeUndefined();
    await without.runtime.dispose();
    const busy = fakeShell({
      ["folder_pick"]: () =>
        Promise.reject(
          Object.assign(new Error("busy"), { reason: "saturated" }),
        ),
      ["shell_capabilities"]: () =>
        Promise.resolve({
          folderPicker: true,
          nodeService: false,
          nodeServiceInstalled: false,
          schemaVersion: "maia.shell/capabilities/v1",
        }),
    });
    const page = await pageOf(makeShellPageStore(Effect.succeed(busy.bridge)));
    expect(
      await Effect.runPromise(
        Effect.flip(page.pickFolder ?? Effect.die("no chooser")),
      ),
    ).toStrictEqual({ text: "A folder chooser is already open." });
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
