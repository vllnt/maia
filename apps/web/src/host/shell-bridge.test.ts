import { describe, expect, it } from "vitest";

import { shellBridge } from "./shell-bridge";

describe("the bridge over Desktop's webview", () => {
  it("is carried by Desktop's registry projection", () => {
    expect(shellBridge.projection).toBe("desktop");
  });
});
