/**
 * Glyph geometry from lucide-react-native 1.30.0 and lucide-react 0.468.0,
 * under the ISC and MIT notices kept in third-party/lucide.
 */
export type IconShape =
  | {
      readonly cx: number;
      readonly cy: number;
      readonly kind: "circle";
      readonly r: number;
    }
  | { readonly d: string; readonly kind: "path" };

/** Stroked shapes on a 24-unit grid. */
export const iconGlyphs = {
  activity: [
    {
      d: "M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2",
      kind: "path",
    },
  ],
  arrowLeft: [
    { d: "m12 19-7-7 7-7", kind: "path" },
    { d: "M19 12H5", kind: "path" },
  ],
  arrowUp: [
    { d: "m5 12 7-7 7 7", kind: "path" },
    { d: "M12 19V5", kind: "path" },
  ],
  chevronRight: [{ d: "m9 18 6-6-6-6", kind: "path" }],
  circleAlert: [
    { cx: 12, cy: 12, kind: "circle", r: 10 },
    { d: "M12 8v4", kind: "path" },
    { d: "M12 16h.01", kind: "path" },
  ],
  circleCheck: [
    { cx: 12, cy: 12, kind: "circle", r: 10 },
    { d: "m9 12 2 2 4-4", kind: "path" },
  ],
  circleSlash: [
    { cx: 12, cy: 12, kind: "circle", r: 10 },
    { d: "M22 2 2 22", kind: "path" },
  ],
  circleStop: [
    { cx: 12, cy: 12, kind: "circle", r: 10 },
    {
      d: "M10 9h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z",
      kind: "path",
    },
  ],
  clock: [
    { cx: 12, cy: 12, kind: "circle", r: 10 },
    { d: "M12 6v6h4.5", kind: "path" },
  ],
  ellipsis: [
    { cx: 12, cy: 12, kind: "circle", r: 1 },
    { cx: 19, cy: 12, kind: "circle", r: 1 },
    { cx: 5, cy: 12, kind: "circle", r: 1 },
  ],
  listFilter: [
    { d: "M3 6h18", kind: "path" },
    { d: "M7 12h10", kind: "path" },
    { d: "M10 18h4", kind: "path" },
  ],
  listPlus: [
    { d: "M11 12H3", kind: "path" },
    { d: "M16 6H3", kind: "path" },
    { d: "M16 18H3", kind: "path" },
    { d: "M18 9v6", kind: "path" },
    { d: "M21 12h-6", kind: "path" },
  ],
  loaderCircle: [{ d: "M21 12a9 9 0 1 1-6.219-8.56", kind: "path" }],
  mic: [
    { d: "M12 19v3", kind: "path" },
    { d: "M19 10v2a7 7 0 0 1-14 0v-2", kind: "path" },
    { d: "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0z", kind: "path" },
  ],
  micOff: [
    { d: "M12 19v3", kind: "path" },
    { d: "M15 9.34V5a3 3 0 0 0-5.68-1.33", kind: "path" },
    { d: "M16.95 16.95A7 7 0 0 1 5 12v-2", kind: "path" },
    { d: "M18.89 13.23A7 7 0 0 0 19 12v-2", kind: "path" },
    { d: "m2 2 20 20", kind: "path" },
    { d: "M9 9v3a3 3 0 0 0 5.12 2.12", kind: "path" },
  ],
  plus: [
    { d: "M5 12h14", kind: "path" },
    { d: "M12 5v14", kind: "path" },
  ],
  search: [
    { cx: 11, cy: 11, kind: "circle", r: 8 },
    { d: "m21 21-4.3-4.3", kind: "path" },
  ],
  send: [
    {
      d: "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z",
      kind: "path",
    },
    { d: "m21.854 2.147-10.94 10.939", kind: "path" },
  ],
  triangleAlert: [
    {
      d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3",
      kind: "path",
    },
    { d: "M12 9v4", kind: "path" },
    { d: "M12 17h.01", kind: "path" },
  ],
  x: [
    { d: "M18 6 6 18", kind: "path" },
    { d: "m6 6 12 12", kind: "path" },
  ],
} as const satisfies Readonly<Record<string, readonly IconShape[]>>;

export type IconGlyph = keyof typeof iconGlyphs;

const ariaHiddenProperty = "aria-hidden" as const;

/**
 * Root SVG attributes of a decorative glyph. The control or heading beside it
 * carries the label, so the glyph stays out of the accessibility tree: through
 * `aria-hidden` in the DOM, and through the native accessibility props, which
 * a DOM element does not accept, on iOS and Android.
 */
export function iconFrameProps(input: {
  readonly color: string;
  readonly platform: "native" | "web";
  readonly size: number;
  readonly strokeWidth: number;
}) {
  return {
    ...(input.platform === "web"
      ? { [ariaHiddenProperty]: true }
      : {
          accessibilityElementsHidden: true,
          importantForAccessibility: "no-hide-descendants" as const,
        }),
    fill: "none",
    height: input.size,
    stroke: input.color,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    strokeWidth: input.strokeWidth,
    viewBox: "0 0 24 24",
    width: input.size,
  } as const;
}
