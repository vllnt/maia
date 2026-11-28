import { Effect, Layer, Option, Ref, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";
import { describe, expect, it } from "vitest";

import { writeKey } from "../../browser-store";

import { type Seen, type Watched, watchedOf } from "./changes";
import { NOTICE_LIMIT, notifyChanges } from "./notices";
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

import type { SessionRow } from "..";

const row = (id: string, status: SessionRow["status"]): SessionRow => ({
  age: "1m",
  executor: "alpha",
  id,
  result: "",
  status,
  statusLine: "",
  title: `Session ${id}`,
  updatedAt: "2026-11-26T10:00:00.000Z",
  when: "1m ago",
});

const watched = (statuses: readonly SessionRow["status"][]) =>
  watchedOf(
    {
      projects: [
        {
          avatar: { initial: "P", tone: 1 },
          id: "p1",
          name: "Pantry",
          sessions: statuses.map((status, index) => row(String(index), status)),
          unread: 0,
        },
      ],
    },
    "w1",
  );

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

/** Records the Session each opened notice names. */
const recordIn = (opened: string[]) => (each: Watched) => {
  opened.push(each.session.id);
};

/** Runs two snapshots through the notices, with notifications turned on or off in the store. */
const twoSnapshots = (
  browser: ReturnType<typeof browserOf>,
  steps: {
    readonly first: readonly Watched[];
    readonly next: readonly Watched[];
  },
  on = true,
) => {
  const opened: string[] = [];
  Effect.runSync(
    Effect.gen(function* () {
      if (on) yield* writeKey(NOTIFY_KEY, "on");
      const last = yield* Ref.make<Option.Option<Seen>>(Option.none());
      yield* notifyChanges(last, steps.first, recordIn(opened));
      yield* notifyChanges(last, steps.next, recordIn(opened));
    }).pipe(
      Effect.provide(Layer.merge(browser.layer, KeyValueStore.layerMemory)),
    ),
  );
  return opened;
};

describe("OS notifications on what changed", () => {
  const steps = {
    first: watched(["running", "running", "running", "idle"]),
    next: watched(["needs-you", "failed", "done", "running"]),
  };

  it("tells a move into NEEDS YOU, a failure and an end, and a click opens that Session", () => {
    const browser = browserOf("granted", true);
    const opened = twoSnapshots(browser, steps);
    expect(browser.shown.map(([{ body, tag }]) => [tag, body])).toEqual([
      ["maia-session-0", "Waits on you"],
      ["maia-session-1", "Failed"],
      ["maia-session-2", "Finished"],
    ]);
    browser.shown[1]?.[1]();
    expect(opened).toEqual(["1"]);
  });

  it("tells nothing on the first snapshot, in sight, without permission or turned off", () => {
    const quiet = [
      browserOf("granted", false),
      browserOf("denied", true),
      browserOf("default", true),
    ];
    quiet.forEach((browser) => {
      twoSnapshots(browser, steps);
      expect(browser.shown).toEqual([]);
    });
    const off = browserOf("granted", true);
    twoSnapshots(off, steps, false);
    expect(off.shown).toEqual([]);
    const first = browserOf("granted", true);
    twoSnapshots(first, { first: steps.next, next: steps.next });
    expect(first.shown).toEqual([]);
  });

  it("caps a burst", () => {
    const browser = browserOf("granted", true);
    twoSnapshots(browser, {
      first: watched(["running", "running", "running", "running", "running"]),
      next: watched(["failed", "failed", "failed", "failed", "failed"]),
    });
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
