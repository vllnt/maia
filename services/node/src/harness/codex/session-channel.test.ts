import { describe, expect, it } from "vitest";

import { codexTransportError } from "./session-channel.js";
import { CodexTransportFailure } from "./transport/index.js";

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
