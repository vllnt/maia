import { describe, expect, it } from "@effect/vitest";

import { hostHook, makeWireCodec, type WireLine } from "./wire.js";

/** The frame of a hook of the host's own settings, with what the hook printed. */
const hookFrame = (subtype: string, printed: object = {}) => ({
  ["hook_event"]: "SessionStart",
  subtype,
  type: "system",
  ...printed,
});

/** A line the process wrote with that frame. */
const hookLine = (subtype: string, printed: object = {}): WireLine => ({
  frame: hookFrame(subtype, printed),
  process: 1,
  wire: "out",
});

const SILENT = { ["exit_code"]: 0, output: "", stderr: "", stdout: "" };

describe("a hook of the recording host's own settings", () => {
  it.each(["hook_started", "hook_progress", "hook_response"])(
    "is silent in a %s frame that holds no text",
    (subtype) => {
      expect(hostHook(hookLine(subtype))).toBe("silent");
      expect(hostHook(hookLine(subtype, SILENT))).toBe("silent");
    },
  );

  it.each(["output", "stderr", "stdout"])(
    "is worded once the hook printed to %s",
    (key) => {
      expect(
        hostHook(hookLine("hook_response", { ...SILENT, [key]: "ready" })),
      ).toBe("worded");
    },
  );

  it("is no other frame, and no line the adapter wrote", () => {
    expect(hostHook(hookLine("init"))).toBeUndefined();
    expect(
      hostHook({ frame: hookFrame("hook_started"), process: 1, wire: "in" }),
    ).toBeUndefined();
    expect(
      hostHook({ frame: "hook_started", process: 1, wire: "out" }),
    ).toBeUndefined();
  });
});

const ITEM = "0198c2de-7a11-4c3e-9b52-1f0e5d6a7b8c";

const itemLine = (id: string): WireLine => ({
  frame: { item: { id } },
  process: 1,
  wire: "out",
});

/** A launch line as an adapter makes it, with its tools and session ids. */
const observed = (tools: string, ...ids: string[]) =>
  `{"launch":{"arguments":["--tools","${tools}",${ids.map((id) => `"--session-id=${id}"`).join(",")}]},"process":1,"wire":"launch"}`;

describe("a wire codec", () => {
  it("names an id of a recording's trace as its wire names it", () => {
    const codec = makeWireCodec([], (text) => text);
    expect(codec.recorded(itemLine(ITEM))).toContain('"id":"<uuid-1>"');
    expect(codec.traced(ITEM)).toBe("<uuid-1>");
    expect(codec.traced("msg_1")).toBe("msg_1");
  });

  it("names an id of a replay's trace by the token its wire bound", () => {
    const recording = makeWireCodec([], (text) => text);
    const text = recording.recorded(itemLine(ITEM));
    const replay = makeWireCodec([], (each) => each);
    const played = JSON.stringify(replay.played(text));
    const minted = /[0-9a-f-]{36}/u.exec(played)?.[0] ?? "";
    expect(minted).not.toBe(ITEM);
    expect(replay.traced(minted)).toBe("<uuid-1>");
  });

  it("names a file a CLI dated by the recorded time, in the folders of that day", () => {
    const codec = makeWireCodec([], (text) => text);
    const frame = {
      path: "/sessions/2026/11/28/rollout-2026-11-28T01-19-30-a.jsonl",
    };
    expect(codec.recorded({ frame, process: 1, wire: "out" })).toContain(
      '"/sessions/2026/01/01/rollout-2026-01-01T00-00-00-a.jsonl"',
    );
  });

  it("zeroes what a clock or the system gave a process line, and nothing an adapter wrote", () => {
    const codec = makeWireCodec([], (text) => text);
    const frame = {
      createdAt: 1_795_827_454,
      durationMs: 12,
      processId: "70153",
    };
    expect(codec.recorded({ frame, process: 1, wire: "out" })).toContain(
      '{"createdAt":0,"durationMs":0,"processId":"0"}',
    );
    expect(codec.recorded({ frame, process: 1, wire: "in" })).toContain(
      '{"createdAt":1795827454,"durationMs":12,"processId":"70153"}',
    );
  });

  it("takes a changed launch in a launch refresh, keeping each id the recording named", () => {
    const codec = makeWireCodec([], (text) => text);
    const recorded =
      '{"launch":{"arguments":["--tools","Read","--session-id=<uuid-1>"]},"process":1,"wire":"launch"}';
    expect(codec.relaunched(recorded, observed("Read,Grep", ITEM))).toBe(
      recorded.replace("Read", "Read,Grep"),
    );
    /* The codec binds the id now: a later line that names it keeps the token. */
    expect(codec.traced(ITEM)).toBe("<uuid-1>");
    expect(
      makeWireCodec([], (text) => text).relaunched(
        recorded,
        observed("Read", ITEM, "00000000-0000-4000-8000-000000000001"),
      ),
    ).toBeUndefined();
  });

  it("keeps the recorded launch in a refresh when the adapter's matches it", () => {
    const codec = makeWireCodec([], (text) => text);
    const recorded =
      '{"launch":{"arguments":["--session-id=<uuid-1>"]},"process":1,"wire":"launch"}';
    expect(codec.relaunched(recorded, recorded.replace("<uuid-1>", ITEM))).toBe(
      recorded,
    );
  });
});
