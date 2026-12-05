import { describe, expect, it } from "vitest";

import {
  CodexSessionChannel,
  codexTransportError,
  codexTurnBudget,
} from "./session-channel.js";
import {
  CodexJsonLineTransport,
  CodexTransportFailure,
} from "./transport/index.js";

describe("Codex transport failures as Session errors", () => {
  it.each([
    { ended: false, label: "a plain exit", reason: "runtime_exited" },
    {
      ended: true,
      label: "an exit in the middle of a record",
      reason: "protocol_invalid",
    },
  ] as const)(
    "reports $label as a runtime process exit",
    ({ ended, reason }) => {
      const error = codexTransportError(
        new CodexTransportFailure(reason, undefined, ended),
      );

      expect(error.processExit).toBe(true);
    },
  );

  it("reports an invalid record from a running process as invalid, not as an exit", () => {
    const error = codexTransportError(
      new CodexTransportFailure("protocol_invalid"),
    );

    expect(error).toMatchObject({ code: "frame_invalid" });
    expect(error.processExit).toBeUndefined();
  });
});

const noOperation = (): void => undefined;

describe("a turn's route", () => {
  it("releases once: a late second release leaves the next turn's route holding the channel", () => {
    const channel = new CodexSessionChannel(
      new CodexJsonLineTransport(() => true),
    );
    const route = () =>
      channel.route({
        budget: codexTurnBudget,
        onFailure: noOperation,
        onRecord: noOperation,
      });
    const first = route();
    first.release();
    const next = route();

    // An interrupted turn settles twice: once in its own run, once for the interrupt.
    expect(() => {
      first.release();
    }).not.toThrow();
    expect(route).toThrow(
      "The Codex JSON transport already has an active route.",
    );
    next.release();
    expect(route).not.toThrow();
  });
});
