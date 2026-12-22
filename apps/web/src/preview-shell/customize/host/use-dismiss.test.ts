import { describe, expect, it } from "vitest";

import { type ClosePress, closesCustomise } from "./use-dismiss";

const press = (changes: Partial<ClosePress> = {}): ClosePress => ({
  defaultPrevented: false,
  inCustomise: false,
  inField: false,
  key: "Escape",
  ...changes,
});

describe("closesCustomise", () => {
  it("closes on Escape from inside Customise, a field included", () => {
    expect(closesCustomise(press({ inCustomise: true }))).toBe(true);
    expect(closesCustomise(press({ inCustomise: true, inField: true }))).toBe(
      true,
    );
  });

  it("closes on Escape from the shell behind the panel", () => {
    expect(closesCustomise(press())).toBe(true);
  });

  it("leaves Escape to a field outside Customise", () => {
    expect(closesCustomise(press({ inField: true }))).toBe(false);
  });

  it("leaves Escape to whatever took it first, such as an open menu", () => {
    expect(closesCustomise(press({ defaultPrevented: true }))).toBe(false);
    expect(
      closesCustomise(press({ defaultPrevented: true, inCustomise: true })),
    ).toBe(false);
  });

  it("ignores every other key", () => {
    expect(closesCustomise(press({ inCustomise: true, key: "Enter" }))).toBe(
      false,
    );
    expect(closesCustomise(press({ key: "Esc" }))).toBe(false);
  });
});
