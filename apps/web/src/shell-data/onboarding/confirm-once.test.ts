import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import {
  Connection,
  makeConnection,
  type WriteFailure,
} from "../../connection";
import { type Command, type CommandState, makeConfirmLatch } from "../../host";
import { fakePage } from "../../testing/fake-page";

import { confirmOnce } from "./confirm-once";

type Program = Effect.Effect<string, WriteFailure, Connection>;

/** A command that records the programs it runs and stays at the state the test gives it. */
const recorded = <TValue>(state: CommandState<TValue>) => {
  const runs: Program[] = [];
  const command: Command<TValue> = {
    reset: () => {
      // The step's resets are the screen's own: nothing to record here.
    },
    run: (program) => {
      runs.push(program.pipe(Effect.map(String)));
    },
    state,
  };
  return { command, runs };
};

const settle = (program: Program) =>
  Effect.runSync(
    Effect.exit(
      Effect.provide(
        program,
        Layer.succeed(
          Connection,
          makeConnection(
            fakePage(() => Response.json({}, { status: 500 })).platform,
          ),
        ),
      ),
    ),
  );

const NOTHING = () => {
  // The receipt's follow-up is the screen's own.
};

const step = () => {
  const preview = recorded<string>({ status: "done", value: "preview" });
  const confirm = recorded<string>({ status: "idle" });
  const latch = makeConfirmLatch();
  return { confirm, latch, preview };
};

describe("an onboarding step's confirmation", () => {
  it("sends one confirmation for two presses before the screen renders again", () => {
    const { confirm, latch, preview } = step();
    const press = confirmOnce(
      { confirm: confirm.command, latch, preview: preview.command },
      (value: string) => Effect.succeed(`receipt for ${value}`),
      NOTHING,
    );
    press();
    press();
    expect(confirm.runs).toHaveLength(1);
  });

  it("confirms again after the person previews again", () => {
    const { confirm, latch, preview } = step();
    const press = confirmOnce(
      { confirm: confirm.command, latch, preview: preview.command },
      (value: string) => Effect.succeed(`receipt for ${value}`),
      NOTHING,
    );
    press();
    latch.open();
    press();
    expect(confirm.runs).toHaveLength(2);
  });

  it("lets the person confirm again after the Node refused, under the same preview", () => {
    const { confirm, latch, preview } = step();
    const press = confirmOnce(
      { confirm: confirm.command, latch, preview: preview.command },
      (): Program => Effect.fail({ text: "The Node refused it." }),
      NOTHING,
    );
    press();
    const [first] = confirm.runs;
    if (first !== undefined) settle(first);
    press();
    expect(confirm.runs).toHaveLength(2);
  });

  it("sends nothing while no preview is there to confirm", () => {
    const preview = recorded<string>({ status: "running" });
    const confirm = recorded<string>({ status: "idle" });
    confirmOnce(
      {
        confirm: confirm.command,
        latch: makeConfirmLatch(),
        preview: preview.command,
      },
      (value: string) => Effect.succeed(value),
      NOTHING,
    )();
    expect(confirm.runs).toHaveLength(0);
  });
});
