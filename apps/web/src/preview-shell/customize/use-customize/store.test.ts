import { Deferred, Effect, Layer, ManagedRuntime, Schedule } from "effect";
import { KeyValueStore } from "effect/persistence";
import { afterAll, describe, expect, it } from "vitest";

import { readKey, writeKey } from "../../../browser-store";
import { type CustomizeState, DEFAULT_CONFIG, viewOf } from "../document";

import { phraseBookProposerLayer, Proposer } from "./proposer";
import { STORAGE_KEY } from "./storage";
import {
  type CustomizeRuntime,
  type CustomizeStore,
  makeCustomizeStore,
} from "./store";

const runtimes: CustomizeRuntime[] = [];

/** A device of its own: memory for storage, and the proposer a test names. */
const deviceOf = (
  proposer: Layer.Layer<Proposer> = phraseBookProposerLayer,
): CustomizeRuntime => {
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(KeyValueStore.layerMemory, proposer),
  );
  runtimes.push(runtime);
  return runtime;
};

afterAll(async () => {
  await Promise.all(runtimes.map((runtime) => runtime.dispose()));
});

/** Resolves with the first state that passes `done`, now or after a change. */
const until = (
  store: CustomizeStore,
  done: (state: CustomizeState) => boolean,
): Promise<CustomizeState> => {
  const found = Deferred.makeUnsafe<CustomizeState>();
  const look = () => {
    if (done(store.current()))
      Deferred.doneUnsafe(found, Effect.succeed(store.current()));
  };
  const leave = store.subscribe(look);
  look();
  return Effect.runPromise(
    Deferred.await(found).pipe(Effect.ensuring(Effect.sync(leave))),
  );
};

/** What the device holds under the document's key, once the store's write landed. */
const storedOn = (
  runtime: CustomizeRuntime,
  holds: (text: string | undefined) => boolean,
) =>
  runtime.runPromise(
    readKey(STORAGE_KEY).pipe(
      Effect.flatMap((text) =>
        holds(text) ? Effect.succeed(text) : Effect.fail("not yet"),
      ),
      Effect.retry({ schedule: Schedule.spaced("5 millis"), times: 50 }),
    ),
  );

describe("the customise store", () => {
  it("starts from the default on a device that kept nothing", () => {
    const store = makeCustomizeStore(deviceOf());
    expect(viewOf(store.current())).toStrictEqual(DEFAULT_CONFIG);
    expect(store.current().saved.history).toStrictEqual([]);
  });

  it("previews what a request means, saves it on Keep, and a later visit reads it back", async () => {
    const device = deviceOf();
    const store = makeCustomizeStore(device);
    store.propose("make the sidebar denser");
    const previewed = await until(store, ({ busy }) => !busy);
    expect(viewOf(previewed).theme.density).toBe("compact");
    expect(previewed.draft).toMatchObject({
      by: "assistant",
      request: "make the sidebar denser",
    });
    expect(await device.runPromise(readKey(STORAGE_KEY))).toBeUndefined();
    store.keep();
    await until(store, ({ saved }) => saved.history.length === 1);
    await storedOn(device, (text) => text !== undefined);
    const later = makeCustomizeStore(device).current();
    expect(later.saved.config.theme.density).toBe("compact");
    expect(later.saved.history).toHaveLength(1);
    expect(later.draft).toBeUndefined();
  });

  it("saves nothing when the preview is discarded", async () => {
    const device = deviceOf();
    const store = makeCustomizeStore(device);
    store.stage([{ density: "compact", kind: "set-density" }]);
    store.discard();
    expect(viewOf(store.current())).toStrictEqual(DEFAULT_CONFIG);
    expect(await device.runPromise(readKey(STORAGE_KEY))).toBeUndefined();
  });

  it("undoes a kept change on the device too", async () => {
    const device = deviceOf();
    const store = makeCustomizeStore(device);
    store.stage([{ density: "compact", kind: "set-density" }]);
    store.keep();
    await until(store, ({ saved }) => saved.history.length === 1);
    store.undo();
    await until(store, ({ saved }) => saved.history.length === 0);
    await storedOn(device, (text) => text?.includes('"history":[]') === true);
    expect(makeCustomizeStore(device).current().saved.config).toStrictEqual(
      DEFAULT_CONFIG,
    );
  });

  it("says what it can do when a request means nothing it can change", async () => {
    const store = makeCustomizeStore(deviceOf());
    store.propose("delete my Project");
    const refused = await until(store, ({ busy }) => !busy);
    expect(refused.refusal).toMatch(/^I can change the theme/u);
    expect(refused.draft).toBeUndefined();
  });

  it.each([
    [
      "a change the app does not know",
      { changes: [{ css: "*{}", kind: "inject-css" }], summary: "x" },
    ],
    ["free text", "Sure! I made your sidebar denser."],
    [
      "a sound-looking change that makes an unsound document",
      {
        changes: [{ hue: "red", kind: "set-status-hue", status: "running" }],
        summary: "x",
      },
    ],
  ])(
    "refuses a model's answer that is %s, and changes nothing",
    async (_name, answer) => {
      const store = makeCustomizeStore(
        deviceOf(
          Layer.succeed(Proposer, { propose: () => Effect.succeed(answer) }),
        ),
      );
      store.propose("anything");
      const refused = await until(store, ({ busy }) => !busy);
      expect(refused.refusal).toBeTypeOf("string");
      expect(refused.draft).toBeUndefined();
      expect(viewOf(refused)).toStrictEqual(DEFAULT_CONFIG);
    },
  );

  it.each([
    ["junk", "{not json"],
    [
      "another shape",
      JSON.stringify({ config: { theme: "dark" }, history: [] }),
    ],
    [
      "an unsound document",
      JSON.stringify({
        config: {
          ...DEFAULT_CONFIG,
          theme: { ...DEFAULT_CONFIG.theme, status: { running: "red" } },
        },
        history: [],
      }),
    ],
  ])(
    "falls back to the default when the device holds %s",
    async (_name, text) => {
      const device = deviceOf();
      await device.runPromise(writeKey(STORAGE_KEY, text));
      expect(makeCustomizeStore(device).current().saved.config).toStrictEqual(
        DEFAULT_CONFIG,
      );
    },
  );
});
