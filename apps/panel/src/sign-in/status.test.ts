import { describe, expect, it } from "vitest";

import { makeSignInStatus } from "./status.js";

describe("the sign-in status", () => {
  it("starts, then tells each listener once per change until it unsubscribes", () => {
    const status = makeSignInStatus();
    const heard: string[] = [];
    const unsubscribe = status.subscribe(() => {
      heard.push(status.current());
    });
    expect(status.current()).toBe("starting");
    status.set("signed-in");
    status.set("signed-in");
    status.set("signed-out");
    unsubscribe();
    status.set("refused");
    expect(heard).toEqual(["signed-in", "signed-out"]);
    expect(status.current()).toBe("refused");
  });
});
