import { describe, expect, it } from "vitest";

import { DEFAULT_CONFIG, HUES } from "./schema";
import { cssOf, HUE_VALUES, variablesOf } from "./tokens";

/** The relative luminance of an `L C H` colour, through OKLab and linear sRGB, each channel kept in gamut. */
const luminanceOf = (lch: string): number => {
  const [lightness = 0, chroma = 0, hue = 0] = lch.split(" ").map(Number);
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.396_337_777_4 * a + 0.215_803_757_3 * b) ** 3;
  const m = (lightness - 0.105_561_345_8 * a - 0.063_854_172_8 * b) ** 3;
  const s = (lightness - 0.089_484_177_5 * a - 1.291_485_548 * b) ** 3;
  const channel = (value: number) => Math.min(1, Math.max(0, value));
  return (
    0.2126 *
      channel(4.076_741_662_1 * l - 3.307_711_591_3 * m + 0.230_969_929_2 * s) +
    0.7152 *
      channel(
        -1.268_438_004_6 * l + 2.609_757_401_1 * m - 0.341_319_396_5 * s,
      ) +
    0.0722 *
      channel(-0.004_196_086_3 * l - 0.703_418_614_7 * m + 1.707_614_701 * s)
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
      ":root:root{--shell-rail-project-h:1.75rem;--shell-rail-session-h:1.375rem;--shell-thread-row-h:2.875rem;--radius:0;--radius-control:0;--radius-surface:0;--status-ring:0.546 0.215 262.88;}" +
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
