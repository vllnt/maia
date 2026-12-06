import type { InboxSettleResult } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import type { CommandState } from "../../command/index.js";
import { scriptedReads } from "../../testing/scripted-reads.js";
import { answerWith } from "../../testing/scripted-transport.js";

import { settleRun, settleText } from "./must-read.js";
import { makeMustRead } from "./testing/approval-fixtures.js";

const failed = (
  failure: Extract<CommandState<InboxSettleResult>, { status: "failed" }>,
) => settleText(failure);

describe("Mark read of a must-read text (MUSTREAD-1)", () => {
  it("settles the item at the revision the person read, under the command's ID", async () => {
    const item = makeMustRead(2, { revision: "4" });
    const { client, requests } = scriptedReads(
      answerWith({ "inbox.settle": { refusal: "approval_closed" } }),
    );
    await expect(
      settleRun(client)(item, {
        commandId: "command_inbox",
        options: {
          messageId: "panel_test",
          signal: new AbortController().signal,
        },
      }),
    ).rejects.toThrow();
    expect(requests).toMatchObject([
      {
        method: "inbox.settle",
        parameters: {
          commandId: "command_inbox",
          expectedRevision: "4",
          itemId: item.itemId,
        },
      },
    ]);
  });

  it("says in words what a mark came to", () => {
    expect(settleText({ status: "idle" })).toBe("");
    expect(settleText({ status: "running" })).toBe("Marking it read…");
    expect(failed({ reason: "conflict", status: "failed" })).toContain(
      "not marked read",
    );
    expect(failed({ reason: "offline", status: "failed" })).toContain(
      "Retry sends the same mark again",
    );
    expect(
      failed({ code: "approval_closed", reason: "unknown", status: "failed" }),
    ).toBe("This text was already marked read.");
    expect(failed({ reason: "unknown", status: "failed" })).toBe(
      "The Node could not mark this text read.",
    );
  });
});
