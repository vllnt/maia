import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, type Fault, makeConnection } from "../connection";
import type { Loaded } from "../host";
import { fakePage, refused } from "../testing/fake-page";

import {
  NO_NODE,
  type NodeLifecycle,
  type NodeReading,
  nodeStatusView,
  readNodeStatus,
} from "./node-status";

const answered = (
  lifecycle: NodeLifecycle,
  name = "dogfood",
): Loaded<NodeReading, Fault> => ({
  status: "ready",
  value: { lifecycle, name },
});

describe("the Node connection status", () => {
  it("shows Connecting, neutral, until the Node answers", () => {
    expect(nodeStatusView({ status: "loading" })).toStrictEqual({
      label: "Connecting",
      text: "Connecting…",
      tone: "neutral",
    });
  });

  it("shows Connected, green, beside the Node's name for a Node that is ready", () => {
    expect(nodeStatusView(answered("ready", "maia-one"))).toStrictEqual({
      label: "Connected",
      text: "maia-one",
      tone: "success",
    });
  });

  it.each(["draining", "starting"] as const)(
    "warns for a Node that is %s",
    (lifecycle) => {
      expect(nodeStatusView(answered(lifecycle)).tone).toBe("warning");
    },
  );

  it.each(["failed", "stopped"] as const)(
    "flags a Node that is %s as a danger",
    (lifecycle) => {
      expect(nodeStatusView(answered(lifecycle)).tone).toBe("danger");
    },
  );

  it.each([
    ["offline", "Node unreachable"],
    ["unavailable", "Node out of date"],
    ["denied", "Access denied"],
  ] as const)(
    "says %s as %s, in danger, and that no Node is connected",
    (fault, label) => {
      expect(nodeStatusView({ fault, status: "failed" })).toStrictEqual({
        label,
        text: NO_NODE,
        tone: "danger",
      });
    },
  );

  it("reads node.status over the connection and fails as denied when the Node refuses it", async () => {
    const page = fakePage(refused);
    const layer = Layer.succeed(Connection, makeConnection(page.platform));
    const fault = await Effect.runPromise(
      readNodeStatus.pipe(Effect.flip, Effect.provide(layer)),
    );
    expect(fault).toBe("denied");
    expect(page.sent[0]?.body).toContain('"method":"node.status"');
  });
});
