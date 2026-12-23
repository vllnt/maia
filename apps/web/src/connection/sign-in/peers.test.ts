import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { NO_PEERS, type OpenTabChannel, peerTabsOf } from "./peers";

/** The origin's tabs as one in-memory channel: a post reaches every other tab, never the sender. */
const tabsChannel = () => {
  const tabs: EventTarget[] = [];
  return class TabDouble extends EventTarget {
    constructor() {
      super();
      tabs.push(this);
    }

    postMessage(data: unknown) {
      tabs
        .filter((tab) => tab !== this)
        .forEach((tab) => {
          tab.dispatchEvent(new MessageEvent("message", { data }));
        });
    }
  };
};

/** A browser that has no `BroadcastChannel`. */
const noChannel = (): OpenTabChannel | undefined => undefined;

describe("peerTabsOf", () => {
  it("has no peers when the browser has no channel", () => {
    expect(peerTabsOf(noChannel())).toBe(NO_PEERS);
  });

  it("has no peers when the browser refuses to open the channel", () => {
    const refusing = class extends EventTarget {
      constructor() {
        super();
        throw new Error("blocked");
      }

      postMessage() {
        // Never reached: the channel does not open.
      }
    };
    expect(peerTabsOf(refusing)).toBe(NO_PEERS);
  });

  it("tells every other tab of a sign-out, and not the tab that signed out", () => {
    const open = tabsChannel();
    const here = peerTabsOf(open);
    const there = peerTabsOf(open);
    const heardHere = vi.fn();
    const heardThere = vi.fn();
    here.onSignOut(heardHere);
    there.onSignOut(heardThere);
    Effect.runSync(here.announceSignOut);
    expect(heardThere).toHaveBeenCalledTimes(1);
    expect(heardHere).not.toHaveBeenCalled();
  });
});
