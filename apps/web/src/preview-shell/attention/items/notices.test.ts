import { Effect, Layer, Ref, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";
import { describe, expect, it } from "vitest";

import { writeKey } from "../../../browser-store";
import type { NodeInboxEntry } from "../..";

import { hostAttentionOf, sessionAttentionOf } from "./items";
import {
  attentionCountOf,
  type AttentionSnapshot,
  NOTICE_LIMIT,
  notifyChanges,
} from "./notices";
import {
  closeOffer,
  type Notice,
  Notifier,
  NOTIFY_KEY,
  type Permission,
  readNotifyOn,
  readOffer,
  setNotifyOn,
} from "./notifier";

const AT = "2026-11-26T10:00:00.000Z";
const session = (kind: NodeInboxEntry["kind"], id: string, revision = "1") => {
  const item = sessionAttentionOf(
    { at: AT, id, kind, revision, sessionId: `session_${id}` },
    {
      href: `/s/${id}`,
      title: `Session ${id}`,
    },
  );
  if (item === undefined) throw new Error("The test needs an attention item.");
  return item;
};
const sessions = (...items: ReturnType<typeof session>[]) => ({
  items,
  nodeKey: "local",
});
const disk = hostAttentionOf({
  at: Date.parse(AT),
  id: "remote:build",
  name: "Build",
  pressure: { level: "warn", resources: ["disk"] },
});

type Browser = {
  readonly asked: { count: number };
  readonly shown: (readonly [Notice, () => void])[];
};

/** A browser that records each notice, with a permission, a tab in or out of sight and an answer to the ask. */
const browserOf = (
  permission: Permission,
  away: boolean,
  answer: Permission = permission,
): Browser & { readonly layer: Layer.Layer<Notifier> } => {
  const shown: (readonly [Notice, () => void])[] = [];
  const asked = { count: 0 };
  const layer = Layer.succeed(Notifier, {
    away: Effect.succeed(away),
    hidden: Effect.succeed(away),
    permission: Effect.succeed(permission),
    request: Effect.sync(() => {
      asked.count += 1;
      return answer;
    }),
    setTitle: () => Effect.void,
    show: (notice, onClick) =>
      Effect.sync(() => {
        shown.push([notice, onClick]);
      }),
    title: Effect.succeed("Maia"),
    titleChanges: Stream.empty,
  });
  return { asked, layer, shown };
};

const tell = (
  browser: ReturnType<typeof browserOf>,
  snapshots: readonly AttentionSnapshot[],
  on = true,
) => {
  const opened: string[] = [];
  run(
    browser,
    Effect.gen(function* () {
      if (on) yield* writeKey(NOTIFY_KEY, "on");
      const last = yield* Ref.make<AttentionSnapshot>({ hosts: [] });
      yield* Effect.forEach(
        snapshots,
        (snapshot) =>
          notifyChanges(last, snapshot, (item, origin) => {
            opened.push(
              origin === undefined ? item.href : `${origin}:${item.href}`,
            );
          }),
        { discard: true },
      );
    }),
  );
  return opened;
};

describe("browser attention", () => {
  const first = { hosts: [], sessions: sessions() };
  const next = {
    hosts: [disk],
    sessions: sessions(
      session("approval", "approve"),
      session("question", "question"),
    ),
  };
  const final = {
    hosts: [disk],
    sessions: sessions(
      session("failed_turn", "failed"),
      session("finished_session", "done"),
    ),
  };

  it("uses the same items for the badge and notices, and does not repeat a held item", () => {
    const browser = browserOf("granted", true);
    const opened = tell(browser, [first, next, next, final, final]);
    expect(attentionCountOf(next)).toBe(3);
    expect(browser.shown.map(([{ body }]) => body)).toEqual([
      "disk",
      "Asks for your approval",
      "Asked you a question",
      "failed",
      "Finished",
    ]);
    browser.shown[0]?.[1]();
    browser.shown[2]?.[1]();
    expect(opened).toEqual(["/preview/settings/machines", "local:/s/question"]);
  });

  it("baselines a new connection and leaves the prior baseline during a missed read", () => {
    const browser = browserOf("granted", true);
    tell(browser, [
      { ...next, hosts: [] },
      { hosts: [] },
      { ...next, hosts: [] },
      { hosts: [], sessions: { ...final.sessions, nodeKey: "remote:build" } },
    ]);
    expect(browser.shown).toEqual([]);
  });

  it("starts a new Inbox baseline after sign-out", () => {
    const browser = browserOf("granted", true);
    tell(browser, [
      first,
      { hosts: [], signedOut: true },
      { ...next, hosts: [] },
    ]);
    expect(browser.shown).toEqual([]);
  });

  it("tells each kind that needs the person, and counts it once", () => {
    const browser = browserOf("granted", true);
    const needs = {
      hosts: [disk],
      sessions: sessions(
        session("secret_request", "secret"),
        session("must_read", "read"),
      ),
    };
    tell(browser, [first, needs, needs]);
    expect(attentionCountOf(needs)).toBe(3);
    expect(browser.shown.map(([{ body }]) => body)).toEqual([
      "disk",
      "Asks for a secret",
      "Asks you to read something",
    ]);
  });

  it("in sight, tells a background Session's item alone, never the focused Session's or a machine's", () => {
    const browser = browserOf("granted", false);
    const focused = { ...next, focused: "session_approve" };
    const opened = tell(browser, [first, focused]);
    expect(browser.shown.map(([{ body }]) => body)).toEqual([
      "Asked you a question",
    ]);
    browser.shown[0]?.[1]();
    expect(opened).toEqual(["local:/s/question"]);
    const away = browserOf("granted", true);
    tell(away, [first, focused]);
    expect(away.shown).toHaveLength(3);
  });

  it("stays quiet without permission or when turned off", () => {
    const denied = browserOf("denied", true);
    tell(denied, [first, next]);
    expect(denied.shown).toEqual([]);
    const off = browserOf("granted", true);
    tell(off, [first, next], false);
    expect(off.shown).toEqual([]);
  });

  it("caps a burst of Node notices", () => {
    const browser = browserOf("granted", true);
    const items = Array.from({ length: NOTICE_LIMIT + 2 }, (_, index) =>
      session("failed_turn", String(index)),
    );
    tell(browser, [first, { hosts: [], sessions: sessions(...items) }]);
    expect(browser.shown).toHaveLength(NOTICE_LIMIT);
  });
});

/** Runs a program against a fake browser and a store in memory. */
const run = <TValue>(
  browser: ReturnType<typeof browserOf>,
  program: Effect.Effect<TValue, never, KeyValueStore.KeyValueStore | Notifier>,
) =>
  Effect.runSync(
    program.pipe(
      Effect.provide(Layer.merge(browser.layer, KeyValueStore.layerMemory)),
    ),
  );

describe("the notification choice in this browser", () => {
  it("does not ask again when the browser leaves permission undecided", () => {
    const browser = browserOf("default", true);
    run(browser, Effect.andThen(setNotifyOn(true), setNotifyOn(true)));
    expect(browser.asked.count).toBe(1);
  });

  it("asks the browser once from the person's click, and stays off when it refuses", () => {
    const allowed = browserOf("default", true, "granted");
    expect(
      run(
        allowed,
        Effect.gen(function* () {
          const permission = yield* setNotifyOn(true);
          return {
            offer: yield* readOffer,
            on: yield* readNotifyOn,
            permission,
          };
        }),
      ),
    ).toEqual({ offer: false, on: true, permission: "granted" });
    expect(allowed.asked.count).toBe(1);
    const refused = browserOf("default", true, "denied");
    expect(run(refused, Effect.andThen(setNotifyOn(true), readNotifyOn))).toBe(
      false,
    );
  });

  it("is off until the person turns it on, and the bell offers it until answered", () => {
    const browser = browserOf("granted", true);
    expect(
      run(
        browser,
        Effect.gen(function* () {
          const before = { offer: yield* readOffer, on: yield* readNotifyOn };
          yield* closeOffer;
          return { before, offer: yield* readOffer };
        }),
      ),
    ).toEqual({ before: { offer: true, on: false }, offer: false });
    expect(browser.asked.count).toBe(0);
  });
});
