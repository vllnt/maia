import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { shareLaunches, withLaunches, withoutLaunches } from "./launches.js";

const launch = (tools: string, process: number) =>
  `{"launch":{"arguments":["--tools","${tools}"]},"process":${String(process)},"wire":"launch"}`;

const SIMPLE = [
  '{"do":"send"}',
  launch("Read", 1),
  '{"frame":{},"process":1,"wire":"out"}',
].join("\n");

const FORK = [launch("Read", 1), launch("Read,Grep", 2)].join("\n");

describe("an executor's launches", () => {
  it("live once, each keyed by the scenario and process that made it first", () => {
    const { launches, texts } = shareLaunches([
      { scenario: "simple", text: SIMPLE },
      { scenario: "fork", text: FORK },
    ]);
    expect(launches).toBe(
      [
        '{"key":"simple/1","launch":{"arguments":["--tools","Read"]}}',
        '{"key":"fork/2","launch":{"arguments":["--tools","Read,Grep"]}}',
        "",
      ].join("\n"),
    );
    expect(texts.map(({ text }) => text)).toEqual([
      SIMPLE.replace(
        launch("Read", 1),
        '{"launch":"simple/1","process":1,"wire":"launch"}',
      ),
      [
        '{"launch":"simple/1","process":1,"wire":"launch"}',
        '{"launch":"fork/2","process":2,"wire":"launch"}',
      ].join("\n"),
    ]);
  });

  it.effect("write out whole again, byte for byte", () =>
    Effect.gen(function* () {
      const { launches, texts } = shareLaunches([
        { scenario: "simple", text: SIMPLE },
        { scenario: "fork", text: FORK },
      ]);
      const whole = yield* Effect.forEach(texts, ({ text }) =>
        withLaunches("test", text, launches),
      );
      expect(whole).toEqual([SIMPLE, FORK]);
      expect(withoutLaunches(SIMPLE)).toBe(
        '{"do":"send"}\n{"frame":{},"process":1,"wire":"out"}',
      );
    }),
  );

  it.effect("fail a fixture that names a launch the file lacks", () =>
    Effect.gen(function* () {
      const refusal = yield* Effect.flip(
        withLaunches(
          "claude-code simple",
          '{"launch":"simple/9","process":1,"wire":"launch"}',
          "",
        ),
      );
      expect(refusal.message).toBe(
        "The fixture of claude-code simple names the launch simple/9, which its launches.jsonl lacks.",
      );
    }),
  );

  it("leave a scenario with no launch as it is, and an empty file", () => {
    expect(
      shareLaunches([{ scenario: "simple", text: '{"do":"send"}' }]),
    ).toEqual({
      launches: "",
      texts: [{ scenario: "simple", text: '{"do":"send"}' }],
    });
  });
});
