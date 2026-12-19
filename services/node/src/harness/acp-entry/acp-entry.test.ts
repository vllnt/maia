import type { EXECUTOR_IDS } from "@maiaos/protocol";
import { describe, expectTypeOf, it } from "vitest";

import type { AcpEntry } from "./acp-entry.js";

describe("an ACP entry's type", () => {
  it("names an executor a person approves, never a free string", () => {
    expectTypeOf<
      typeof EXECUTOR_IDS.antigravity | typeof EXECUTOR_IDS.grokCli
    >().toExtend<AcpEntry["id"]>();
    expectTypeOf<"not-an-executor">().not.toExtend<AcpEntry["id"]>();
  });

  it("declares a read mode the agent must confirm, with its platforms, or declares it unenforced", () => {
    expectTypeOf<"unenforced">().toExtend<AcpEntry["readMode"]>();
    expectTypeOf<{
      enforcedPlatforms: readonly ["darwin"];
      modeId: "plan";
    }>().toExtend<AcpEntry["readMode"]>();
    expectTypeOf<{ modeId: "plan" }>().not.toExtend<AcpEntry["readMode"]>();
    expectTypeOf<"enforced">().not.toExtend<AcpEntry["readMode"]>();
  });
});
