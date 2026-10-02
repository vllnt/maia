import { describe, expect, it } from "vitest";

import type { ManagedProcessSnapshot } from "../../runtime/process/resource/contract/contract.js";

import {
  ConversationActivityTracker,
  conversationProcessUsage,
} from "./observation.js";

describe("conversation activity tracking", () => {
  it("counts records, keeps only a bounded kind and the latest time", () => {
    let now = 1000;
    const tracker = new ConversationActivityTracker(() => now);
    expect(tracker.snapshot()).toEqual({
      declinedRequests: 0,
      eventCount: 0,
    });
    tracker.record("item/started:commandExecution");
    now = 2500;
    tracker.declined("request:item/commandExecution/requestApproval");
    tracker.record("x".repeat(300));
    expect(tracker.snapshot()).toEqual({
      declinedRequests: 1,
      eventCount: 3,
      lastEventAt: 2500,
      lastEventKind: "x".repeat(128),
    });
    tracker.record("");
    expect(tracker.snapshot().lastEventKind).toBeUndefined();
  });

  it("omits unmeasurable process values rather than reporting zero", () => {
    const unavailable = {
      reason: "unsupported_platform",
      semantic: "rss",
      state: "unavailable",
    } as const;
    const available = (value: number) =>
      ({
        semantic: "measured",
        source: "native",
        state: "available",
        value,
      }) as const;
    const snapshot = {
      target: {
        cpuTimeMilliseconds: available(830.6),
        processCount: available(3),
        rssBytes: unavailable,
        wallTimeMilliseconds: available(-4),
      },
    } as unknown as ManagedProcessSnapshot;
    expect(conversationProcessUsage(snapshot)).toEqual({
      cpuTimeMilliseconds: 831,
      processCount: 3,
      wallTimeMilliseconds: 0,
    });
  });
});
