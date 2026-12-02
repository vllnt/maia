import { describe, expect, it } from "vitest";

import { processResourcePolicy } from "../../runtime/process/resource/contract/index.js";

import { executorSessionMemoryBytes } from "./memory.js";

describe("executorSessionMemoryBytes", () => {
  it("gives a host-authority Session the host policy's cap (SELF-FU12)", () => {
    expect(executorSessionMemoryBytes({ hostAuthority: {} })).toBe(
      processResourcePolicy.maximumMemoryBytes,
    );
    expect(
      executorSessionMemoryBytes({
        hostAuthority: { permission: "bypassPermissions" },
      }),
    ).toBe(64 * 1024 * 1024 * 1024);
  });

  it("keeps every sandboxed Session at 4 GiB", () => {
    expect(executorSessionMemoryBytes({})).toBe(4 * 1024 * 1024 * 1024);
  });
});
