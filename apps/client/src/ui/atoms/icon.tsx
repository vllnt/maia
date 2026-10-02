import { Platform } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

import { icon } from "../theme";

import {
  iconFrameProps,
  type IconGlyph,
  iconGlyphs,
  type IconShape,
} from "./icon-glyphs";

export type IconProps = {
  readonly color: string;
  readonly glyph: IconGlyph;
  readonly size: number;
  readonly strokeWidth?: number;
};

function IconShapeElement({ shape }: { readonly shape: IconShape }) {
  if (shape.kind === "circle") {
    return <Circle cx={shape.cx} cy={shape.cy} r={shape.r} />;
  }
  return <Path d={shape.d} />;
}

/** A decorative glyph; the control or heading beside it carries the label. */
export function Icon({
  color,
  glyph,
  size,
  strokeWidth = icon.strokeWidth,
}: IconProps) {
  return (
    <Svg
      {...iconFrameProps({
        color,
        platform: Platform.OS === "web" ? "web" : "native",
        size,
        strokeWidth,
      })}
    >
      {iconGlyphs[glyph].map((shape: IconShape) => (
        <IconShapeElement key={JSON.stringify(shape)} shape={shape} />
      ))}
    </Svg>
  );
}
