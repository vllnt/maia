import type { ProjectPageBlock } from "@maiaos/protocol";
import { cn } from "@vllnt/ui";

import { META_TEXT, MUTED } from "../../dock";

type ChartBody = Extract<ProjectPageBlock, { readonly type: "chart" }>["body"];
type Scale = (value: number) => number;

/** The box every chart and sparkline draws in; the SVG stretches it to its width. */
const BOX = { height: 100, width: 300 };
const VIEW_BOX = `0 0 ${String(BOX.width)} ${String(BOX.height)}`;

/** One static theme colour per series, in order; none of them is a status. */
const SERIES = [
  "oklch(var(--shell-text-primary))",
  "oklch(var(--status-unread))",
  "oklch(var(--shell-text-secondary))",
  "oklch(var(--shell-text-muted))",
] as const;

/**
 * A scale over `values`: where a value sits from 0 (lowest) to 1 (highest).
 * It halves the values when their span overflows, so the extreme doubles
 * stay finite and subnormal ones stay apart; on a flat or single-point
 * series every value sits in the middle, never at `NaN` or infinity.
 */
export const scaleOf = (values: readonly number[]): Scale => {
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const half = Number.isFinite(high - low) ? 1 : 2;
  const span = high / half - low / half;
  return (value) => {
    const level = (value / half - low / half) / span;
    return Number.isFinite(level) ? level : 0.5;
  };
};

const yOf = (scale: Scale, value: number): number =>
  (1 - scale(value)) * BOX.height;

/** One series as a line across the box; a single point is a dot in the middle. */
const Line = ({ line, points, scale }: LineProps) => {
  const ink = { stroke: SERIES[line], vectorEffect: "non-scaling-stroke" };
  const [only] = points;
  return points.length === 1 && only !== undefined ? (
    <circle
      {...ink}
      cx={BOX.width / 2}
      cy={yOf(scale, only)}
      fill={ink.stroke}
      r={1}
      strokeWidth={6}
    />
  ) : (
    <polyline
      {...ink}
      fill="none"
      points={points
        .map(
          (value, at) =>
            `${String((at / (points.length - 1)) * BOX.width)},${String(yOf(scale, value))}`,
        )
        .join(" ")}
      strokeWidth={2}
    />
  );
};
type LineProps = {
  readonly line: number;
  readonly points: readonly number[];
  readonly scale: Scale;
};

/** A metric's recent values, oldest first; decoration, so readers skip it. */
export const Sparkline = ({
  points,
}: {
  readonly points: readonly number[];
}) =>
  points.length < 2 ? null : (
    <svg
      aria-hidden="true"
      className="inline-block h-4 w-16 align-middle"
      preserveAspectRatio="none"
      viewBox={VIEW_BOX}
    >
      <Line line={0} points={points} scale={scaleOf(points)} />
    </svg>
  );

/**
 * A stored chart drawn from fixed shapes and numbers alone, every series on
 * one scale: a line each, or bars side by side in each slot, rising from
 * zero. Its summary is the accessible name and the caption; its labels and
 * legend stay text.
 */
export const Chart = ({ body }: { readonly body: ChartBody }) => {
  const values = body.series.flatMap(({ points }) => points);
  const scale = scaleOf(body.kind === "bar" ? [0, ...values] : values);
  const slots = Math.max(...body.series.map(({ points }) => points.length));
  const width = BOX.width / slots / (body.series.length + 1);
  const zero = yOf(scale, 0);
  return (
    <figure className="m-0 space-y-1">
      <svg
        aria-label={body.summary}
        className="block h-28 w-full"
        preserveAspectRatio="none"
        role="img"
        viewBox={VIEW_BOX}
      >
        {body.series.flatMap(({ points }, line) =>
          body.kind === "bar"
            ? points.map((value, index) => (
                <rect
                  fill={SERIES[line]}
                  height={Math.max(Math.abs(zero - yOf(scale, value)), 1)}
                  key={`${String(line)}:${String(index)}`}
                  width={width}
                  x={(index * BOX.width) / slots + (line + 0.5) * width}
                  y={Math.min(zero, yOf(scale, value))}
                />
              ))
            : [<Line key={line} line={line} points={points} scale={scale} />],
        )}
      </svg>
      {body.labels === undefined || body.labels.length === 0 ? null : (
        <div className={cn(META_TEXT, MUTED, "flex justify-between gap-x-2")}>
          <span>{body.labels[0]}</span>
          <span>{body.labels.at(-1)}</span>
        </div>
      )}
      <figcaption className={cn(META_TEXT, "flex flex-wrap gap-x-3")}>
        <span className="w-full break-words">{body.summary}</span>
        {body.series.map(({ label }, line) => (
          <span className="break-words" key={line}>
            <span aria-hidden="true" style={{ color: SERIES[line] }}>
              ●
            </span>{" "}
            {label}
          </span>
        ))}
        <span className={MUTED}>
          {String(Math.min(...values))}–{String(Math.max(...values))}
          {body.unit === undefined ? "" : ` ${body.unit}`}
        </span>
      </figcaption>
    </figure>
  );
};
