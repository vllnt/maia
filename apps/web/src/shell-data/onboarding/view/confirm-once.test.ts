import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import {
  Connection,
  makeConnection,
  type WriteFailure,
} from "../../../connection";
import {
  type Command,
  type CommandState,
  makeConfirmLatch,
} from "../../../host";
import { fakePage } from "../../../testing/fake-page";

import { confirmOnce, type ConfirmStep, previewAgain } from "./confirm-once";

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

/** One onboarding step with a preview the Node gave, and the latch its screen keeps. */
const step = () => {
  const preview = recorded<string>({ status: "done", value: "preview" });
  const confirm = recorded<string>({ status: "idle" });
  const shown: ConfirmStep<string, string> = {
    confirm: confirm.command,
    latch: makeConfirmLatch(),
    preview: preview.command,
  };
  return { confirm, preview, shown };
};

const receipt = (value: string) => Effect.succeed(`receipt for ${value}`);

const refused = (): Program => Effect.fail({ text: "The Node refused it." });

describe("an onboarding step's confirmation", () => {
  it("sends one confirmation for two presses before the screen renders again", () => {
    const { confirm, shown } = step();
    confirmOnce(shown, receipt, NOTHING);
    confirmOnce(shown, receipt, NOTHING);
    expect(confirm.runs).toHaveLength(1);
  });

  // The Executors step asks for its account setup preview with no follow-up;
  // the Import step refreshes the reading once its preview came.
  it.each([
    ["the account setup", undefined],
    ["the import", NOTHING],
  ])(
    "confirms %s preview the person asked for again, after it sent the confirmation of the one before",
    (_flow, onPreviewed) => {
      const { confirm, preview, shown } = step();
      confirmOnce(shown, receipt, NOTHING);
      previewAgain(shown, Effect.succeed("a new preview"), onPreviewed);
      confirmOnce(shown, receipt, NOTHING);
      expect(preview.runs).toHaveLength(1);
      expect(confirm.runs).toHaveLength(2);
    },
  );

  it("lets the person confirm again after the Node refused, under the same preview", () => {
    const { confirm, shown } = step();
    confirmOnce(shown, refused, NOTHING);
    const [first] = confirm.runs;
    if (first !== undefined) settle(first);
    confirmOnce(shown, refused, NOTHING);
    expect(confirm.runs).toHaveLength(2);
  });

  it("lets nothing through when the confirmation of an earlier preview fails after the person previewed again", () => {
    const { confirm, shown } = step();
    confirmOnce(shown, refused, NOTHING);
    previewAgain(shown, Effect.succeed("a new preview"));
    confirmOnce(shown, refused, NOTHING);
    const [earlier] = confirm.runs;
    if (earlier !== undefined) settle(earlier);
    confirmOnce(shown, refused, NOTHING);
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
      receipt,
      NOTHING,
    );
    expect(confirm.runs).toHaveLength(0);
  });
});
