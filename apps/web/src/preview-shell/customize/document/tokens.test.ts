import { describe, expect, it } from "vitest";

import { DEFAULT_CONFIG, HUES } from "./schema";
import { cssOf, HUE_VALUES, variablesOf } from "./tokens";

/** The relative luminance of an `L C H` colour, through OKLab and linear sRGB, each channel kept in gamut. */
const luminanceOf = (lch: string): number => {
  const [lightness = 0, chroma = 0, hue = 0] = lch.split(" ").map(Number);
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const channel = (value: number) => Math.min(1, Math.max(0, value));
  return (
    0.2126 * channel(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) +
    0.7152 * channel(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) +
    0.0722 * channel(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  );
};

const onWhite = (lch: string) => 1.05 / (luminanceOf(lch) + 0.05);
const onBlack = (lch: string) => (luminanceOf(lch) + 0.05) / 0.05;

describe("the theme's tables", () => {
  it("give no style sheet for the default document", () => {
    expect(cssOf(DEFAULT_CONFIG)).toBe("");
  });

  it.each(HUES)(
    "keep %s readable at 4.5:1 on the light and the dark canvas",
    (hue) => {
      expect(onWhite(HUE_VALUES[hue].light)).toBeGreaterThanOrEqual(4.5);
      expect(onBlack(HUE_VALUES[hue].dark)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("set a changed status per mode, and leave the others to the app's own sheet", () => {
    const { dark, light, shared } = variablesOf({
      ...DEFAULT_CONFIG,
      theme: { ...DEFAULT_CONFIG.theme, status: { running: "blue" } },
    });
    expect(light).toStrictEqual({ ["--status-ring"]: HUE_VALUES.blue.light });
    expect(dark).toStrictEqual({ ["--status-ring"]: HUE_VALUES.blue.dark });
    expect(shared).toStrictEqual({});
  });

  it("write a sheet that outranks the app's `:root` and `.dark` rules", () => {
    expect(
      cssOf({
        ...DEFAULT_CONFIG,
        theme: {
          density: "compact",
          font: "mono",
          radius: "square",
          status: { running: "blue" },
        },
      }),
    ).toBe(
      ":root:root{--shell-rail-project-h:1.75rem;--shell-rail-session-h:1.375rem;--shell-row-h:1.75rem;--shell-thread-row-h:2.875rem;--radius:0;--radius-control:0;--radius-surface:0;--status-ring:0.546 0.215 262.88;}" +
        ":root:root.dark{--status-ring:0.623 0.188 259.81;}",
    );
  });

  it("only ever set variables: no selector but the root, no property but a custom one", () => {
    const css = cssOf({
      ...DEFAULT_CONFIG,
      theme: {
        density: "compact",
        font: "sans",
        radius: "round",
        status: {
          done: "teal",
          failed: "pink",
          needsYou: "orange",
          running: "violet",
          unread: "green",
        },
      },
    });
    const declarations = css
      .replaceAll(/:root:root(?:\.dark)?\{/gu, "")
      .replaceAll("}", "")
      .split(";")
      .filter((line) => line !== "");
    expect(declarations.every((line) => line.startsWith("--"))).toBe(true);
    expect(css).not.toMatch(/url\(|@import|expression|</u);
  });
});
