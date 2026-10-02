import assert from "node:assert/strict";
import test from "node:test";

import { iconFrameProps, iconGlyphs, type IconShape } from "./icon-glyphs.ts";

const ariaHiddenProperty = "aria-hidden" as const;

const onGrid = (value: number) => value >= 0 && value <= 24;

const shapeOnGrid = (shape: IconShape) => {
  if (shape.kind === "path") return shape.d.length > 0;
  return [shape.cx - shape.r, shape.cx + shape.r].every(onGrid);
};

void test("icon glyphs stay decorative and draw on the 24-unit grid", () => {
  assert.deepEqual(
    iconFrameProps({ color: "currentColor", size: 20, strokeWidth: 2 }),
    {
      accessibilityElementsHidden: true,
      [ariaHiddenProperty]: true,
      fill: "none",
      height: 20,
      importantForAccessibility: "no-hide-descendants",
      stroke: "currentColor",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      strokeWidth: 2,
      viewBox: "0 0 24 24",
      width: 20,
    },
  );
  assert.deepEqual(Object.keys(iconGlyphs).toSorted(), [
    "circleSlash",
    "loaderCircle",
    "mic",
    "micOff",
    "send",
    "triangleAlert",
  ]);
  assert.ok(Object.values(iconGlyphs).flat().every(shapeOnGrid));
});
