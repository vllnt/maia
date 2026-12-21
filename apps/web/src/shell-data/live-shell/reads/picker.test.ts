import { Effect, Layer, Option } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, type Fault, makeConnection } from "../../../connection";
import type { LiveSource } from "../../../host";
import type { PickerOffer } from "../../../preview-shell/conversation/picker";
import { fakePage, refused } from "../../../testing/fake-page";
import { hostSource } from "../../machines";

import { loadSourceOf, offerSourceOf } from "./picker";

const OFFER: PickerOffer = { executors: [] };

/** Runs a source's read against a page whose Node refuses everything, and counts what reached it. */
const readOf = async <TValue>(
  read: Effect.Effect<TValue, Fault, Connection>,
) => {
  const page = fakePage(refused);
  const value = await Effect.runPromise(
    read.pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  return { sent: page.sent.length, value };
};

/** A picker source that counts its reads. */
const countedPicker = () => {
  let reads = 0;
  const source: LiveSource<PickerOffer, Fault> = {
    every: "60 seconds",
    onDefect: "offline",
    read: Effect.sync(() => {
      reads += 1;
      return OFFER;
    }),
  };
  return { reads: () => reads, source };
};

describe("offerSourceOf", () => {
  it("reads the offer at the picker's pace while signed in, and nothing while signed out", async () => {
    const picker = countedPicker();
    const signedIn = offerSourceOf(picker.source, true);
    const signedOut = offerSourceOf(picker.source, false);
    expect(signedIn.every).toBe("60 seconds");
    const offered = await readOf(signedIn.read);
    expect(offered.value).toEqual(Option.some(OFFER));
    expect(await readOf(signedOut.read)).toEqual({
      sent: 0,
      value: Option.none(),
    });
    expect(picker.reads()).toBe(1);
  });
});

describe("loadSourceOf", () => {
  it("keeps the host read's pace and wake, and reads nothing while the offer lists no machines", async () => {
    const off = loadSourceOf(false);
    expect(off.every).toBe(hostSource.every);
    expect(off.wake).toBe(hostSource.wake);
    expect(await readOf(off.read)).toEqual({ sent: 0, value: Option.none() });
    expect(loadSourceOf(true).read).not.toBe(off.read);
  });
});
