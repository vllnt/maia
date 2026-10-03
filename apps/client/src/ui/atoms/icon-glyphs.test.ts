import assert from "node:assert/strict";
import test from "node:test";

import { iconFrameProps, iconGlyphs, type IconShape } from "./icon-glyphs.ts";

const ariaHiddenProperty = "aria-hidden" as const;

const onGrid = (value: number) => value >= 0 && value <= 24;

const shapeOnGrid = (shape: IconShape) => {
  if (shape.kind === "path") return shape.d.length > 0;
  return [shape.cx - shape.r, shape.cx + shape.r].every(onGrid);
};

const frame = {
  fill: "none",
  height: 20,
  stroke: "currentColor",
  strokeLinecap: "round",
  strokeLinejoin: "round",
  strokeWidth: 2,
  viewBox: "0 0 24 24",
  width: 20,
} as const;

void test("icon glyphs stay decorative and draw on the 24-unit grid", () => {
  const input = { color: "currentColor", size: 20, strokeWidth: 2 } as const;
  assert.deepEqual(iconFrameProps({ ...input, platform: "web" }), {
    ...frame,
    [ariaHiddenProperty]: true,
  });
  assert.deepEqual(iconFrameProps({ ...input, platform: "native" }), {
    ...frame,
    accessibilityElementsHidden: true,
    importantForAccessibility: "no-hide-descendants",
  });
  assert.deepEqual(Object.keys(iconGlyphs).toSorted(), [
    "activity",
    "arrowLeft",
    "arrowUp",
    "audioLines",
    "chevronDown",
    "chevronLeft",
    "chevronRight",
    "circleAlert",
    "circleCheck",
    "circleSlash",
    "circleStop",
    "clock",
    "ellipsis",
    "folderGit",
    "house",
    "layers",
    "list",
    "listFilter",
    "listPlus",
    "loaderCircle",
    "messageCircleQuestion",
    "mic",
    "micOff",
    "plus",
    "search",
    "send",
    "server",
    "settings",
    "triangleAlert",
    "x",
  ]);
  assert.ok(Object.values(iconGlyphs).flat().every(shapeOnGrid));
});
