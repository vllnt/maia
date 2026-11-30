import { describe, expect, it } from "vitest";

import { type SessionStopper, stopUnlessEnded } from "./stop.ts";

const STALE = new Error("The session revision changed before the command.");

/** A Session read as `standings` in turn, whose stops answer `stops` in turn; it records each stop's revision. */
const sessionOf = (
  standings: readonly { readonly revision: string; readonly state: string }[],
  stops: readonly ("refused" | "stopped")[],
) => {
  const stopped: string[] = [];
  const stopper: SessionStopper = {
    show: (attempt) => {
      const standing = standings[attempt - 1];
      return standing === undefined
        ? Promise.reject(new Error("read once too often"))
        : Promise.resolve(standing);
    },
    stop: (revision, attempt) => {
      stopped.push(revision);
      return stops[attempt - 1] === "refused"
        ? Promise.reject(STALE)
        : Promise.resolve();
    },
  };
  return { stopped, stopper };
};

describe("a test's Session stop", () => {
  it("stops a running Session at the revision it reads", async () => {
    const { stopped, stopper } = sessionOf(
      [{ revision: "4", state: "running" }],
      ["stopped"],
    );
    await stopUnlessEnded(stopper);
    expect(stopped).toStrictEqual(["4"]);
  });

  it("reads again and stops at the new revision when a turn settled in between", async () => {
    const { stopped, stopper } = sessionOf(
      [
        { revision: "4", state: "running" },
        { revision: "5", state: "idle" },
      ],
      ["refused", "stopped"],
    );
    await stopUnlessEnded(stopper);
    expect(stopped).toStrictEqual(["4", "5"]);
  });

  it("skips a Session that is over, before or after a refused stop", async () => {
    const over = sessionOf([{ revision: "4", state: "stopped" }], []);
    await stopUnlessEnded(over.stopper);
    expect(over.stopped).toStrictEqual([]);
    const failed = sessionOf(
      [
        { revision: "4", state: "running" },
        { revision: "5", state: "failed" },
      ],
      ["refused"],
    );
    await stopUnlessEnded(failed.stopper);
    expect(failed.stopped).toStrictEqual(["4"]);
  });

  it("fails on a refusal the revision does not explain, and on a second refusal", async () => {
    const same = sessionOf(
      [
        { revision: "4", state: "running" },
        { revision: "4", state: "running" },
      ],
      ["refused"],
    );
    await expect(stopUnlessEnded(same.stopper)).rejects.toBe(STALE);
    const twice = sessionOf(
      [
        { revision: "4", state: "running" },
        { revision: "5", state: "running" },
      ],
      ["refused", "refused"],
    );
    await expect(stopUnlessEnded(twice.stopper)).rejects.toBe(STALE);
  });
});
