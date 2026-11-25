import type { Approval } from "@maiaos/sdk";
import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "vitest";

import { makeApproval } from "../testing/approval-fixtures.js";

import { makeAnnouncer } from "./announce.js";
import {
  BrowserNotifications,
  makeBrowserNotifications,
  NOTICE_TITLE,
} from "./browser.js";
import {
  fakeNotificationApi,
  type ShownRecord,
} from "./testing/fake-notification-api.js";

const one = makeApproval(1);
const two = makeApproval(2);
const three = makeApproval(3);
const four = makeApproval(4);

const tagOf = ({ options }: ShownRecord) => options.tag;

/**
 * One announcer over a stand-in browser. `read` feeds it the reads of a Node,
 * in order; `tags` says which notifications the browser got, and `opened`
 * which requests the person's clicks opened.
 */
const watching = async (permission: NotificationPermission = "granted") => {
  const browser = fakeNotificationApi(permission);
  const layer = Layer.succeed(
    BrowserNotifications,
    makeBrowserNotifications({ api: browser.api, focus: vi.fn() }),
  );
  const announce = await Effect.runPromise(makeAnnouncer);
  const opened: Approval[] = [];
  return {
    ...browser,
    opened,
    read: (...reads: (readonly Approval[])[]) =>
      Effect.runPromise(
        Effect.forEach(
          reads,
          (listed) =>
            announce(listed, (approval) => {
              opened.push(approval);
            }),
          { discard: true },
        ).pipe(Effect.provide(layer)),
      ),
    tags: () => browser.shown.map(tagOf),
  };
};

/** The notifications a stand-in browser got for these reads of a Node. */
const announced = async (...reads: (readonly Approval[])[]) => {
  const watch = await watching();
  await watch.read(...reads);
  return watch;
};

describe("the notifications of new requests", () => {
  it("notify of nothing at the first read: those requests were waiting before the panel looked", async () => {
    const { shown } = await announced([two, one]);
    expect(shown).toEqual([]);
  });

  it("notify once for a request the Node starts to hold, with its identifier as the tag", async () => {
    const { tags } = await announced([two, one], [three, two, one]);
    expect(tags()).toEqual([three.approvalId]);
  });

  it("do not repeat for a request that stays listed across reads", async () => {
    const { tags } = await announced([one], [two, one], [two, one], [two, one]);
    expect(tags()).toEqual([two.approvalId]);
  });

  it("do not repeat for a request that left the list and came back", async () => {
    const { tags } = await announced([two, one], [one], [two, one]);
    expect(tags()).toEqual([]);
  });

  it("notify for each new request of one read, in the order the Node listed them", async () => {
    const { tags } = await announced([one], [four, three, two, one]);
    expect(tags()).toEqual([four.approvalId, three.approvalId, two.approvalId]);
  });

  it("treat a first read of an empty Inbox as the first read, so the next request is new", async () => {
    const { tags } = await announced([], [one]);
    expect(tags()).toEqual([one.approvalId]);
  });

  it("do not repeat, once the person allows notifications, for a request that arrived before they did", async () => {
    const watch = await watching("default");
    await watch.read([one], [two, one]);
    watch.kept.permission = "granted";
    await watch.read([two, one], [three, two, one]);
    expect(watch.tags()).toEqual([three.approvalId]);
  });

  it("open the request of a notification a person clicks", async () => {
    const { click, opened } = await announced([one], [two, one]);
    expect(opened).toEqual([]);
    click(0);
    expect(opened).toEqual([two]);
  });
});

/** The texts of `texts` that appear anywhere in what the browser got. */
const leaked = (shown: readonly ShownRecord[], texts: readonly string[]) =>
  texts.filter((text) => JSON.stringify(shown).includes(text));

describe("what a notification says", () => {
  const asked = makeApproval(5, {
    options: [{ label: "Use the staging database", optionId: "staging" }],
    reason: "Clean the build folder first.",
    sessionId: "session_release_notes",
    summary: "rm -rf dist && pnpm build",
  });
  const itemText = [
    asked.summary,
    asked.reason ?? "",
    asked.sessionId,
    asked.executor,
    "Use the staging database",
  ];

  it("holds the fixed title and the identifier, and none of the request's text", async () => {
    const { shown } = await announced([one], [asked, one]);
    expect(shown).toEqual([
      {
        options: {
          data: { approvalId: asked.approvalId },
          tag: asked.approvalId,
        },
        title: NOTICE_TITLE,
      },
    ]);
    expect(leaked(shown, itemText)).toEqual([]);
  });

  it("is caught when a payload carries the text of its request", () => {
    const bad: ShownRecord = {
      options: { body: asked.summary, tag: asked.approvalId },
      title: NOTICE_TITLE,
    };
    expect(leaked([bad], itemText)).toEqual([asked.summary]);
    expect(
      leaked([{ options: {}, title: `Run ${asked.summary}?` }], itemText),
    ).toEqual([asked.summary]);
  });
});
