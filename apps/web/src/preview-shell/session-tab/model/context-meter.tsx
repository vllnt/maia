"use client";

import { useId, useState } from "react";

import type { SessionContextBreakdown } from "@maiaos/protocol";
import { cn } from "@vllnt/ui";
import { ChevronDown, ChevronRight } from "lucide-react";

import { useMeterVisibility } from "../../../browser-store";
import { FOCUS_RING, META_TEXT, PAD_X, useDock } from "../../dock";
import { PRIMARY, TONE_TEXT } from "../../settings";
import { MeterBar } from "../../settings/machines";

type Seg = SessionContextBreakdown["segments"][number];
const KIND: Record<Seg["kind"], readonly [string, string]> = {
  messages: ["bg-[oklch(var(--ctx-messages))]", "Messages"],
  other: ["bg-[oklch(var(--ctx-other))]", "Unattributed"],
  system: ["bg-[oklch(var(--ctx-system))]", "System"],
  tool_outputs: ["bg-[oklch(var(--ctx-tool-outputs))]", "Tool output"],
  tools: ["bg-[oklch(var(--ctx-tools))]", "Tools"],
};
const tok = (n: number) => {
  if (n >= 1e6) return `${String(Math.round(n / 1e5) / 10)}m`;
  return n >= 1e3 ? `${String(Math.round(n / 100) / 10)}k` : String(n);
};
const pct = (p: number) =>
  `${String(p > 0 && p < 1 ? Math.round(p * 10) / 10 : Math.round(p))}%`;
const toneOf = (u?: number) => {
  if (u === undefined || u < 80) return PRIMARY;
  return u >= 95 ? TONE_TEXT.broken : TONE_TEXT["needs-you"];
};
const noteOf = (b: SessionContextBreakdown) => {
  if (b.overestimated)
    return "Observed bytes exceeded reported total; shares normalized.";
  if (b.compacted)
    return "Post-compaction estimate; retained summary in Unattributed.";
  return b.windowTokens === undefined
    ? "Observed token estimate; harness reported no window size."
    : "Estimated from Maia-observed bytes; provider overhead in Unattributed.";
};
const BOX = cn(
  META_TEXT,
  PAD_X,
  "py-1 text-[oklch(var(--shell-text-secondary))]",
);
const BTN = cn(
  FOCUS_RING,
  "flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--radius-control)] py-1 text-left hover:bg-[oklch(var(--shell-row-hover))] md:min-h-0 [@media(pointer:coarse)]:min-h-11",
);
const BADGE =
  "shrink-0 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-1 text-[10px] leading-tight";
const dot = (k: Seg["kind"]) => (
  <span
    aria-hidden="true"
    className={cn("inline-block size-1.5 shrink-0 rounded-[1px]", KIND[k][0])}
  />
);

const viewOf = (b: SessionContextBreakdown) => {
  const [t, w] = [b.totalTokens, b.windowTokens];
  const used = w ? (t / w) * 100 : undefined;
  const shown = b.segments.filter((s) => s.tokens > 0);
  const sum = shown.reduce((a, s) => a + s.percent, 0);
  const est = b.basis === "estimated" ? `~${tok(t)} est.` : tok(t);
  const head =
    used !== undefined && w ? `${tok(t)} / ${tok(w)} (${pct(used)})` : est;
  const part = shown
    .map((s) => `${KIND[s.kind][1]} ${pct(s.percent)}`)
    .join(", ");
  const segments = shown.map((s) => ({
    className: KIND[s.kind][0],
    label: KIND[s.kind][1],
    percent: sum > 100 ? (s.percent / sum) * 100 : s.percent,
    tokens: s.tokens,
  }));
  const p =
    used === undefined ? 0 : Math.min(100, Math.max(0, Math.round(used)));
  const bar =
    used === undefined
      ? undefined
      : {
          figure: part ? `${head}: ${part}` : head,
          label: "Session context",
          percent: p,
          segments,
        };
  return { bar, head, shown, tone: toneOf(used) };
};

const renderDetails = (
  b: SessionContextBreakdown,
  id: string,
  onUsage: () => void,
) => (
  <div
    className="mt-2 space-y-1.5 border-t border-[oklch(var(--shell-divider))] pt-2"
    id={id}
  >
    <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5">
      {b.segments.map((s) => {
        const win = b.windowTokens ? ` · ${pct(s.percent)} win` : "";
        const u = pct(b.totalTokens ? (s.tokens / b.totalTokens) * 100 : 0);
        return (
          <div className="contents" key={s.kind}>
            <dt className="flex min-w-0 items-center gap-1.5 truncate">
              {dot(s.kind)}
              {KIND[s.kind][1]}
            </dt>
            <dd className="text-right tabular-nums">{`${tok(s.tokens)}${win} · ${u} used`}</dd>
          </div>
        );
      })}
    </dl>
    <p className="text-[oklch(var(--shell-text-muted))]">{noteOf(b)}</p>
    <button
      className={cn(FOCUS_RING, "min-h-11 hover:underline md:min-h-0")}
      onClick={onUsage}
      type="button"
    >
      Open Usage
    </button>
  </div>
);

type Props = {
  readonly breakdown?: SessionContextBreakdown | undefined;
  readonly forceVisible?: boolean;
  readonly initialOpen?: boolean;
};

/** Per-Session context window repartition meter, toggled with host CPU/RAM/Disk meters. */
export const ContextMeter = ({
  breakdown: b,
  forceVisible = false,
  initialOpen = false,
}: Props) => {
  const visible = useMeterVisibility();
  const dock = useDock();
  const [open, setOpen] = useState(initialOpen);
  const id = useId();
  if (!forceVisible && visible !== "on") return null;
  if (b === undefined) {
    return (
      <section aria-label="Session context" className={BOX}>
        <div className="flex items-center justify-between gap-2">
          <span>Context</span>
          <span className="tabular-nums">—</span>
        </div>
      </section>
    );
  }
  const { bar, head, shown, tone } = viewOf(b);
  const Icon = open ? ChevronDown : ChevronRight;
  const title =
    b.basis === "reported" ? "Last reported context" : "Estimated context";
  const est = b.segments.some((s) => s.basis === "estimated");
  return (
    <section aria-label="Session context" className={BOX}>
      <button
        aria-controls={id}
        aria-expanded={open}
        className={BTN}
        onClick={() => {
          setOpen((p) => !p);
        }}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <Icon aria-hidden="true" className="shrink-0" size={12} />
          <span className="truncate">{title}</span>
          {est ? <span className={BADGE}>Est.</span> : null}
        </span>
        <span className={cn("shrink-0 tabular-nums", tone)}>{head}</span>
      </button>
      {bar ? (
        <div className="mt-1">
          <MeterBar {...bar} />
        </div>
      ) : null}
      {shown.length > 0 ? (
        <ul className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[oklch(var(--shell-text-muted))]">
          {shown.map((s) => (
            <li
              className="inline-flex items-center gap-1 tabular-nums"
              key={s.kind}
            >
              {dot(s.kind)}
              {`${KIND[s.kind][1]} ${b.windowTokens === undefined ? tok(s.tokens) : pct(s.percent)}`}
            </li>
          ))}
        </ul>
      ) : null}
      {open
        ? renderDetails(b, id, () => {
            dock.open("usage");
          })
        : null}
    </section>
  );
};
