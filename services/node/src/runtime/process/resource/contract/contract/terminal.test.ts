import { describe, expectTypeOf, it } from "vitest";

import type {
  ManagedInteractiveTerminalProcess,
  ManagedOrdinaryProcess,
  ManagedProcess,
} from "./terminal.js";

describe("a managed process's type", () => {
  it("tells an ordinary process from a Terminal by its control", () => {
    expectTypeOf<ManagedProcess["control"]>().toEqualTypeOf<
      "interactive-terminal" | "process"
    >();
    expectTypeOf<ManagedOrdinaryProcess>().toExtend<ManagedProcess>();
    expectTypeOf<ManagedInteractiveTerminalProcess>().toExtend<ManagedProcess>();
  });

  it("gives only an ordinary process a terminate and only a Terminal its control", () => {
    expectTypeOf<
      ManagedOrdinaryProcess["terminalControl"]
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      ManagedInteractiveTerminalProcess["terminate"]
    >().toEqualTypeOf<undefined>();
    expectTypeOf<
      ManagedInteractiveTerminalProcess["standardInput"]
    >().toEqualTypeOf<undefined>();
  });
});
