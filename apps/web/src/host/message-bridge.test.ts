import {
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  NODE_API_SCHEMA_VERSION,
} from "@maiaos/protocol";
import type { NodeChangesSubscribe, StreamRelayEvent } from "@maiaos/sdk";
import { createShellStreamRelay } from "@maiaos/sdk/shell";
import { describe, expect, it } from "vitest";

import { answerOf, messageBridgeOf } from "./message-bridge";

type Deliver = (id: unknown, event: unknown) => boolean;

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
    deliver: (id: unknown, event: unknown) => mark._deliver(id, event),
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

  it("relays live stream frames by channelId and drops the channel on cancel", async () => {
    const shell = windowAnswering(() => ({ ok: true, value: undefined }));
    const bridge = messageBridgeOf(shell.window);
    const relay = createShellStreamRelay(bridge.command, bridge.openChannel);
    const events: StreamRelayEvent[] = [];
    const cancel = await relay(SUBSCRIBE, (event) => {
      events.push(event);
    });
    expect(shell.posted.at(-1)).toEqual({
      command: "observation_subscribe",
      parameters: {
        frames: { channelId: 1 },
        subscribe: SUBSCRIBE,
        subscriptionId: "observation_1",
      },
    });
    expect(shell.deliver(1, { kind: "frame", text: '{"seq":1}' })).toBe(true);
    expect(shell.deliver(1, { kind: "unknown" })).toBe(false);
    expect(shell.deliver(99, { kind: "frame", text: "other" })).toBe(false);
    await cancel();
    expect(shell.deliver(1, { kind: "frame", text: '{"seq":2}' })).toBe(false);
    expect(events).toEqual([{ kind: "frame", text: '{"seq":1}' }]);
  });

  it("drops a stream channel once it delivers a terminal closed event", async () => {
    const shell = windowAnswering(() => ({ ok: true, value: undefined }));
    const bridge = messageBridgeOf(shell.window);
    const relay = createShellStreamRelay(bridge.command, bridge.openChannel);
    const events: StreamRelayEvent[] = [];
    await relay(SUBSCRIBE, (event) => {
      events.push(event);
    });
    expect(shell.deliver(1, { kind: "closed", reason: "closed" })).toBe(true);
    expect(shell.deliver(1, { kind: "frame", text: "late" })).toBe(false);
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
});
