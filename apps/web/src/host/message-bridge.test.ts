import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  NODE_API_SCHEMA_VERSION,
} from "@maiaos/protocol";
import type { NodeChangesSubscribe, StreamRelayEvent } from "@maiaos/sdk";
import { createShellStreamRelay } from "@maiaos/sdk/shell";
import { describe, expect, it } from "vitest";

import { answerOf, messageBridgeOf } from "./message-bridge";

type Deliver = (id: unknown, event: unknown, documentId?: unknown) => boolean;

const noDelivery: Deliver = () => false;

const makeShellMark = () => {
  let deliver: Deliver = noDelivery;
  return Object.freeze({
    get _deliver() {
      return deliver;
    },
    set _deliver(next: Deliver) {
      deliver = next;
    },
    version: 1,
  });
};

/** A window whose shell registered the message handler, answering each post with `reply`. */
const windowAnswering = (reply: (body: unknown) => unknown) => {
  const posted: unknown[] = [];
  const mark = makeShellMark();
  const postMessage = (body: unknown) => {
    posted.push(body);
    return Promise.resolve(reply(body));
  };
  const window = {
    ["__MAIA_SHELL__"]: mark,
    webkit: { messageHandlers: { maiaShell: { postMessage } } },
  };
  return {
    deliver: (id: unknown, event: unknown, documentId?: unknown) =>
      mark._deliver(id, event, documentId),
    posted,
    window,
  };
};

const rejection = (call: Promise<unknown>) =>
  call.then(
    () => "resolved",
    (error: unknown) => error,
  );

const SUBSCRIBE: NodeChangesSubscribe = {
  kind: "subscribe",
  messageId: "observation_1",
  operationId: "observe.events",
  parameters: {
    maxBatchRecords: MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
    scopes: [{ instanceId: "instance_1", kind: "node" }],
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
};

describe("the bridge over a native message handler", () => {
  it("posts each command with its parameters and resolves with the shell's value", async () => {
    const shell = windowAnswering(() => ({
      ok: true,
      value: { state: "detecting" },
    }));
    const bridge = messageBridgeOf(shell.window);
    expect(bridge.projection).toBe("mobile");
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

  it("relays live stream frames bound to the document token and drops the channel on cancel", async () => {
    const shell = windowAnswering(() => ({ ok: true, value: undefined }));
    const bridge = messageBridgeOf(shell.window);
    const relay = createShellStreamRelay(bridge.command, bridge.openChannel);
    const events: StreamRelayEvent[] = [];
    const cancel = await relay(SUBSCRIBE, (event) => {
      events.push(event);
    });
    const last = shell.posted.at(-1) as {
      parameters: { frames: { channelId: number; documentId: string } };
    };
    const { documentId } = last.parameters.frames;
    expect(last).toEqual({
      command: "observation_subscribe",
      parameters: {
        frames: { channelId: 1, documentId },
        subscribe: SUBSCRIBE,
        subscriptionId: "observation_1",
      },
    });
    expect(
      shell.deliver(1, { kind: "frame", text: "stale-doc" }, "renderer_other"),
    ).toBe(false);
    expect(
      shell.deliver(1, { kind: "frame", text: '{"seq":1}' }, documentId),
    ).toBe(true);
    await cancel();
    expect(
      shell.deliver(1, { kind: "frame", text: '{"seq":2}' }, documentId),
    ).toBe(false);
    expect(events).toEqual([{ kind: "frame", text: '{"seq":1}' }]);
  });

  it("never reinserts a channel closed before subscribe settles", async () => {
    const events: StreamRelayEvent[] = [];
    const shell = windowAnswering((body) => {
      const command = (body as { command?: string }).command;
      if (command === "observation_subscribe") {
        shell.deliver(1, { kind: "closed", reason: "closed" });
      }
      return { ok: true, value: undefined };
    });
    const bridge = messageBridgeOf(shell.window);
    const relay = createShellStreamRelay(bridge.command, bridge.openChannel);
    await relay(SUBSCRIBE, (event) => {
      events.push(event);
    });
    expect(shell.deliver(1, { kind: "frame", text: "after-close" })).toBe(
      false,
    );
    expect(events).toEqual([{ kind: "closed", reason: "closed" }]);
  });

  it("drops a refused subscription channel without disturbing a live stream, and clears all channels on shell_unpair", async () => {
    let denyNext = false;
    const shell = windowAnswering(() =>
      denyNext
        ? { error: { message: "dup", reason: "request_denied" }, ok: false }
        : { ok: true, value: undefined },
    );
    const bridge = messageBridgeOf(shell.window);
    const relay = createShellStreamRelay(bridge.command, bridge.openChannel);
    const liveEvents: StreamRelayEvent[] = [];
    await relay(SUBSCRIBE, (event) => {
      liveEvents.push(event);
    });
    denyNext = true;
    await expect(
      relay(SUBSCRIBE, () => {
        liveEvents.push({ kind: "frame", text: "duplicate-listener" });
      }),
    ).rejects.toThrow();
    expect(shell.deliver(2, { kind: "frame", text: "refused" })).toBe(false);
    expect(shell.deliver(1, { kind: "frame", text: "still-live" })).toBe(true);
    denyNext = false;
    await bridge.command("shell_unpair");
    expect(shell.deliver(1, { kind: "frame", text: "after-unpair" })).toBe(
      false,
    );
    expect(liveEvents).toEqual([{ kind: "frame", text: "still-live" }]);
  });

  it("keeps the other Nodes' channels when the shell unpairs one named Node", async () => {
    const shell = windowAnswering(() => ({ ok: true, value: undefined }));
    const bridge = messageBridgeOf(shell.window);
    const relay = createShellStreamRelay(bridge.command, bridge.openChannel);
    const events: StreamRelayEvent[] = [];
    await relay(SUBSCRIBE, (event) => {
      events.push(event);
    });
    await bridge.command("shell_unpair", { nodeId: "node_b" });
    expect(shell.deliver(1, { kind: "frame", text: "still-live" })).toBe(true);
    expect(events).toEqual([{ kind: "frame", text: "still-live" }]);
  });

  it("settles a channel closed after failed provisional navigation and rejects null or mismatched document tokens", async () => {
    const shell = windowAnswering(() => ({ ok: true, value: undefined }));
    const bridge = messageBridgeOf(shell.window);
    const relay = createShellStreamRelay(bridge.command, bridge.openChannel);
    const events: StreamRelayEvent[] = [];
    await relay(SUBSCRIBE, (event) => {
      events.push(event);
    });
    const last = shell.posted.at(-1) as {
      parameters: { frames: { channelId: number; documentId: string } };
    };
    const { documentId } = last.parameters.frames;
    const absentToken: unknown = JSON.parse("null");
    expect(
      shell.deliver(1, { kind: "closed", reason: "closed" }, absentToken),
    ).toBe(false);
    expect(
      shell.deliver(1, { kind: "closed", reason: "closed" }, "renderer_stale"),
    ).toBe(false);
    expect(
      shell.deliver(1, { kind: "closed", reason: "closed" }, documentId),
    ).toBe(true);
    expect(
      shell.deliver(1, { kind: "frame", text: "after-close" }, documentId),
    ).toBe(false);
    expect(events).toEqual([{ kind: "closed", reason: "closed" }]);
  });

  it("attaches delivered live-frame digests on node_request and clears them on shell_unpair", async () => {
    const shell = windowAnswering(() => ({ ok: true, value: undefined }));
    const bridge = messageBridgeOf(shell.window);
    const relay = createShellStreamRelay(bridge.command, bridge.openChannel);
    const seen: StreamRelayEvent[] = [];
    await relay(SUBSCRIBE, (event) => {
      seen.push(event);
    });
    await bridge.request("node_request", { requestId: "before" });
    expect(shell.posted.at(-1)).toEqual({
      command: "node_request",
      parameters: { requestId: "before" },
    });
    expect(shell.deliver(1, { kind: "frame", text: '{"seq":1}' })).toBe(true);
    await bridge.request("node_request", { requestId: "after" });
    expect(shell.posted.at(-1)).toMatchObject({
      command: "node_request",
      parameters: { requestId: "after" },
      relayAcks: expect.stringMatching(/^[0-9a-f]{8}$/u),
    });
    await bridge.command("shell_unpair");
    await bridge.request("node_request", { requestId: "unpaired" });
    expect(shell.posted.at(-1)).toEqual({
      command: "node_request",
      parameters: { requestId: "unpaired" },
    });
  });
});
