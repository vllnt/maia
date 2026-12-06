import { MARK, MARK_16 } from "./data";

export type MaiaMarkProps = {
  readonly className?: string;
  /** The name the mark announces; absent hides it from screen readers, for a mark beside its name. */
  readonly label?: string;
  /** The width in px; the height follows the drawing. */
  readonly size: number;
};

/** The brand guide draws the hand-snapped 16-pixel mark under this width. */
const FULL_MARK_FROM = 24;

/**
 * The Maia mark inline, in the text colour: the 16-pixel drawing under 24 px,
 * the full mark from 24 px up. No `<title>` and no `id`, so a page can draw it
 * more than once.
 */
export const MaiaMark = ({ className, label, size }: MaiaMarkProps) => {
  const drawing = size < FULL_MARK_FROM ? MARK_16 : MARK;
  const box = drawing.viewBox.split(" ").map(Number);
  const width = box[2] ?? 1;
  const height = box[3] ?? 1;
  const announce =
    label === undefined
      ? { "aria-hidden": true as const, focusable: "false" as const }
      : { "aria-label": label, role: "img" };
  return (
    <svg
      {...announce}
      className={className}
      fill="currentColor"
      height={Math.round((size * height) / width)}
      shapeRendering={drawing === MARK_16 ? "crispEdges" : undefined}
      viewBox={drawing.viewBox}
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      {drawing.inks.map(({ d, opacity }) => (
        <path
          d={d}
          fillOpacity={opacity === 1 ? undefined : opacity}
          key={opacity}
        />
      ))}
    </svg>
  );
};
