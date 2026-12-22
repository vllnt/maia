import { describe, expect, it } from "vitest";

import {
  DEFAULT_DENSITY,
  DEFAULT_THEME,
  densityOf,
  THEME_CHOICES,
  themeOf,
  THEMES,
} from "./appearance";

describe("the Appearance choices", () => {
  it("offers every theme once, in the order the page shows them", () => {
    expect(THEME_CHOICES.map(({ id }) => id)).toEqual([...THEMES]);
  });

  it("labels and explains every choice", () => {
    expect(
      THEME_CHOICES.every(
        ({ detail, label }) => label.trim() !== "" && detail.trim() !== "",
      ),
    ).toBe(true);
  });

  it("starts on the dark theme and comfortable rows", () => {
    expect(DEFAULT_THEME).toBe("dark");
    expect(DEFAULT_DENSITY).toBe("comfortable");
  });
});

describe("themeOf", () => {
  it("keeps a theme it knows", () => {
    expect(themeOf("light")).toBe("light");
    expect(themeOf("system")).toBe("system");
  });

  it("falls back to the default for anything else", () => {
    expect(themeOf()).toBe("dark");
    expect(themeOf("sepia")).toBe("dark");
  });
});

describe("densityOf", () => {
  it("keeps a density it knows", () => {
    expect(densityOf("compact")).toBe("compact");
    expect(densityOf("comfortable")).toBe("comfortable");
  });

  it("falls back to the default for anything else", () => {
    expect(densityOf()).toBe("comfortable");
    expect(densityOf("dense")).toBe("comfortable");
  });
});
