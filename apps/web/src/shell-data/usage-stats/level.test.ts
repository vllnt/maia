import { EXECUTOR_IDS } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { setKeyOf } from "./level";
import type { UsageSession } from "./read";

const first: UsageSession = {
  executor: { connectionId: "connection_one", kind: EXECUTOR_IDS.codex },
  id: "session_home",
  projectId: "project_web",
};
const second: UsageSession = { id: "session_other", projectId: "project_web" };

describe("the key of a set", () => {
  it("changes with the Sessions and their executors, not with a new array", () => {
    const set = [first, second];
    expect(setKeyOf([...set])).toBe(setKeyOf(set));
    expect(setKeyOf([second])).not.toBe(setKeyOf(set));
    const moved = {
      ...first,
      executor: { connectionId: "connection_two", kind: EXECUTOR_IDS.codex },
    };
    expect(setKeyOf([moved])).not.toBe(setKeyOf([first]));
  });
});
