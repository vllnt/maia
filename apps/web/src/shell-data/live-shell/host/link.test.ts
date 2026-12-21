import { describe, expect, it } from "vitest";

import { EMPTY_DATA, type ShellSource } from "../../../preview-shell";

import { withLink } from "./link";

/** A source that counts its reads of the Node. */
const countedSource = () => {
  let refreshes = 0;
  const source: ShellSource = {
    dataOf: () => EMPTY_DATA,
    now: new Date(0).toISOString(),
    refresh: () => {
      refreshes += 1;
    },
    send: () => false,
    stop: () => {
      // Nothing runs to stop.
    },
  };
  return { refreshes: () => refreshes, source };
};

describe("withLink", () => {
  it("leaves the source as it is before the link answers and while it is connected", () => {
    const { source } = countedSource();
    expect(withLink(undefined, source)).toBe(source);
    expect(
      withLink(
        {
          retryNow: () => {
            // A connected link has nothing to retry.
          },
          state: { kind: "connected" },
        },
        source,
      ),
    ).toBe(source);
  });

  it("shows a link that is not connected, and its Retry now ends the waits and reads the Node again", () => {
    const { refreshes, source } = countedSource();
    let retries = 0;
    const linked = withLink(
      {
        retryNow: () => {
          retries += 1;
        },
        state: { kind: "offline", reason: "No answer" },
      },
      source,
    );
    expect(linked.link).toEqual({ kind: "offline", reason: "No answer" });
    linked.retryNow?.();
    expect([retries, refreshes()]).toEqual([1, 1]);
  });
});
