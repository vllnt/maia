import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { Command, CommandState } from "./use-command";
import { flowControls, hasExpired, makeConfirmLatch } from "./use-flow";

/** A command that records its runs and resets and stays at the state the test gives it. */
const recorded = <TValue>(state: CommandState<TValue>) => {
  const runs: unknown[] = [];
  let resets = 0;
  const command: Command<TValue> = {
    reset: () => {
      resets += 1;
    },
    run: (program) => {
      runs.push(program);
    },
    state,
  };
  return { command, resets: () => resets, runs };
};

const INPUT = {
  confirm: (preview: string) => Effect.succeed(`receipt for ${preview}`),
  onDone: () => {
    // The receipt's follow-up is the screen's own: nothing to do here.
  },
  preview: () => Effect.succeed("preview"),
  receipt: (receipt: string) => receipt,
  review: (preview: string) => preview,
};

describe("a preview → confirm change", () => {
  it("sends one confirmation for two presses before the screen renders again", () => {
    const preview = recorded<string>({ status: "done", value: "preview" });
    const confirm = recorded<string>({ status: "idle" });
    const controls = flowControls(
      {
        confirm: confirm.command,
        latch: makeConfirmLatch(),
        preview: preview.command,
      },
      INPUT,
    );
    controls.onConfirm();
    controls.onConfirm();
    expect(confirm.runs).toHaveLength(1);
  });

  it("confirms again after the person asks for a new preview", () => {
    const latch = makeConfirmLatch();
    const preview = recorded<string>({ status: "done", value: "preview" });
    const confirm = recorded<string>({ status: "idle" });
    const controls = flowControls(
      { confirm: confirm.command, latch, preview: preview.command },
      INPUT,
    );
    controls.onConfirm();
    controls.onAsk();
    controls.onConfirm();
    expect(confirm.runs).toHaveLength(2);
    expect(preview.runs).toHaveLength(1);
  });

  it("sends nothing while no preview is there to confirm", () => {
    const preview = recorded<string>({ status: "running" });
    const confirm = recorded<string>({ status: "idle" });
    flowControls(
      {
        confirm: confirm.command,
        latch: makeConfirmLatch(),
        preview: preview.command,
      },
      INPUT,
    ).onConfirm();
    expect(confirm.runs).toHaveLength(0);
    expect(preview.resets()).toBe(0);
  });
});

describe("hasExpired", () => {
  const validUntil = "2026-12-03T08:00:30.000Z";
  const until = Date.parse(validUntil);

  it("holds the offer before its end and drops it from the end on", () => {
    expect(hasExpired({ validUntil }, until - 1)).toBe(false);
    expect(hasExpired({ validUntil }, until)).toBe(true);
  });
});
