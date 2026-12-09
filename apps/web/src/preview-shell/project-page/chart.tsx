import type { ProjectPageBlock } from "@maiaos/protocol";
import { cn } from "@vllnt/ui";

import { META_TEXT, MUTED } from "../dock";

type ChartBody = Extract<ProjectPageBlock, { readonly type: "chart" }>["body"];
type Scale = (value: number) => number;

/** The box every chart and sparkline draws in; the SVG stretches it to its width. */
const BOX = { height: 100, width: 300 };
const VIEW_BOX = `0 0 ${String(BOX.width)} ${String(BOX.height)}`;

/** One static theme colour per series, in order. */
const SERIES = [
  "oklch(var(--shell-text-primary))",
  "oklch(var(--info))",
  "oklch(var(--success))",
  "oklch(var(--warning))",
] as const;

/**
 * A scale over `values`: where a value sits from 0 (lowest) to 1 (highest).
 * Halving first keeps the span finite for the extreme doubles; on a flat or
 * single-point series every value sits in the middle, so no coordinate is
 * ever `NaN` or infinite.
 */
export const scaleOf = (values: readonly number[]): Scale => {
  const low = Math.min(...values) / 2;
  const span = Math.max(...values) / 2 - low;
  return (value) => {
    const level = (value / 2 - low) / span;
    return Number.isFinite(level) ? level : 0.5;
  };
};

const yOf = (scale: Scale, value: number): number =>
  (1 - scale(value)) * BOX.height;

/** One series as a line across the box; a single point sits in the middle. */
const Line = ({ line, points, scale }: LineProps) => (
  <polyline
    fill="none"
    points={points
      .map((value, index) => {
        const x = points.length === 1 ? 0.5 : index / (points.length - 1);
        return `${String(x * BOX.width)},${String(yOf(scale, value))}`;
      })
      .join(" ")}
    stroke={SERIES[line]}
    strokeWidth={2}
    vectorEffect="non-scaling-stroke"
  />
);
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

/** One series' bars, beside the other series' in each slot; a bar rises from zero. */
const Bars = ({ body, line, scale }: BarsProps) => {
  const slots = Math.max(...body.series.map(({ points }) => points.length));
  const width = BOX.width / slots / (body.series.length + 1);
  const zero = yOf(scale, 0);
  return (body.series[line]?.points ?? []).map((value, index) => (
    <rect
      fill={SERIES[line]}
      height={Math.max(Math.abs(zero - yOf(scale, value)), 1)}
      key={index}
      width={width}
      x={(index * BOX.width) / slots + (line + 0.5) * width}
      y={Math.min(zero, yOf(scale, value))}
    />
  ));
};
type BarsProps = {
  readonly body: ChartBody;
  readonly line: number;
  readonly scale: Scale;
};

/**
 * A stored chart drawn from fixed shapes and numbers alone, every series on
 * one scale (with zero for bars). Its summary is the accessible name and the
 * caption; its labels and legend stay text.
 */
export const Chart = ({ body }: { readonly body: ChartBody }) => {
  const values = body.series.flatMap(({ points }) => points);
  const scale = scaleOf(body.kind === "bar" ? [0, ...values] : values);
  return (
    <figure className="m-0 space-y-1">
      <svg
        aria-label={body.summary}
        className="block h-28 w-full"
        preserveAspectRatio="none"
        role="img"
        viewBox={VIEW_BOX}
      >
        {body.series.map(({ points }, line) =>
          body.kind === "bar" ? (
            <Bars body={body} key={line} line={line} scale={scale} />
          ) : (
            <Line key={line} line={line} points={points} scale={scale} />
          ),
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
