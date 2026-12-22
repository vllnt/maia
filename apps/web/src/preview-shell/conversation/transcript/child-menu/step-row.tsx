"use client";

import { type ReactNode, type SyntheticEvent, useState } from "react";

import {
  ChevronRight,
  CircleAlert,
  FileText,
  Layers,
  type LucideIcon,
  Search,
  ShieldCheck,
  ShieldX,
  SquareTerminal,
  Wrench,
} from "lucide-react";

import { FOCUS, TOUCH_TARGET } from "../../../../rows";
import type { SettledApproval } from "../../..";
import { TONE_TEXT } from "../../../settings";
import { askOf, settledLineOf, settledTimeOf } from "../../answer";
import { FindRow, type HistoryMatch } from "../../find";
import { HtmlPreviews } from "../../message";
import { type StepKind, stepLabelOf, type ToolStep } from "../step";

const ICONS: Readonly<Record<StepKind, LucideIcon>> = {
  file: FileText,
  search: Search,
  terminal: SquareTerminal,
  tool: Wrench,
};

/** One 26 px line with no box; on a touch screen the summary grows to 44 px around it. */
const SUMMARY = `group flex w-full min-w-0 cursor-pointer list-none items-center rounded-[var(--radius-control)] text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))] hover:bg-[oklch(var(--shell-row-hover))] [&::-webkit-details-marker]:hidden ${FOCUS} ${TOUCH_TARGET}`;
const LINE =
  "flex h-[var(--shell-step-h)] min-w-0 flex-1 items-center gap-x-2 px-1";
const ICON = "size-3.5 shrink-0";
/** The detail sits under the text, 22 px in (the 14 px icon and its 8 px gap), behind one thin rule. */
const DETAIL =
  "m-0 mb-1 ml-[22px] max-h-60 overflow-auto whitespace-pre-wrap break-words border-l border-[oklch(var(--shell-divider))] pl-3 font-mono text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

type StepProps = {
  readonly children?: ReactNode;
  /** What the open step shows under its line; a shut step renders none of it. */
  readonly detail: ReactNode;
  /** Holds the step open, such as a group that holds a find's hit. */
  readonly held?: boolean;
  readonly icon: ReactNode;
  readonly label: string;
  readonly target?: string;
  /** The full text a cut target stands for. */
  readonly title?: string;
};

/**
 * One step as a native disclosure: its icon, its words and, on hover or
 * focus, a chevron; a press opens its detail. Each step keeps its own open
 * state.
 */
export const Step = ({
  children,
  detail,
  held = false,
  icon,
  label,
  target,
  title,
}: StepProps) => {
  const [toggled, setToggled] = useState(false);
  const open = toggled || held;
  return (
    <details
      onToggle={(event: SyntheticEvent<HTMLDetailsElement>) => {
        setToggled(event.currentTarget.open);
      }}
      open={open}
    >
      <summary className={SUMMARY} data-step-row="" title={title}>
        <span className={LINE} data-step-line="">
          {icon}
          <span className="shrink-0 text-[oklch(var(--shell-text-secondary))]">
            {label}
          </span>
          {target === undefined || target === "" ? null : (
            <span className="min-w-0 flex-1 truncate font-mono">{target}</span>
          )}
          {children}
          <ChevronRight
            aria-hidden="true"
            className={`ml-auto size-3 shrink-0 opacity-0 transition-transform group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-60 ${open ? "rotate-90" : ""}`}
            strokeWidth={1.5}
          />
        </span>
      </summary>
      {open ? detail : null}
    </details>
  );
};

/** The detail of an open step: one `<pre>`, no box. */
const StepDetail = ({ text }: { readonly text: string }) => (
  <pre className={DETAIL} data-step-detail="">
    {text}
  </pre>
);

/** What an open step shows: the raw tool name, its output, and a cut. */
const detailOf = (step: ToolStep): string =>
  [
    step.name,
    step.output,
    step.truncated === true ? "The Node cut this output short." : "",
  ]
    .filter((part) => part !== "")
    .join("\n");

/**
 * A tool the agent ran, as one quiet line: an icon, a verb a person reads
 * and what it acted on. A failed call shows the alert icon. Opening it
 * shows the raw name and the output; an HTML block the output fences
 * keeps its preview under the line.
 */
export const StepRow = ({
  held = false,
  step,
}: {
  readonly held?: boolean;
  readonly step: ToolStep;
}) => {
  const { kind, target, verb } = stepLabelOf(step.name, step.output);
  const failed = step.outcome === "failed";
  const Icon = failed ? CircleAlert : ICONS[kind];
  return (
    <div data-step-outcome={step.outcome ?? "unknown"}>
      <Step
        detail={<StepDetail text={detailOf(step)} />}
        held={held}
        icon={
          <Icon
            aria-hidden="true"
            className={`${ICON} ${failed ? TONE_TEXT.broken : ""}`}
            strokeWidth={1.5}
          />
        }
        label={failed ? `${verb} (failed)` : verb}
        target={target}
        title={`${step.name}${target === "" ? "" : `: ${target}`}`}
      />
      <HtmlPreviews text={step.output} />
    </div>
  );
};

/**
 * A request the Session held open, once it settled, as one step line: how
 * it ended, who decided and when, and its headline. Opening it shows the
 * exact request and the feedback a decline carried.
 */
export const SettledStep = ({
  approval,
}: {
  readonly approval: SettledApproval;
}) => {
  const approved =
    approval.outcome === "approved" || approval.outcome === "answered";
  const Icon = approved ? ShieldCheck : ShieldX;
  const { input, summary } = askOf(approval.summary);
  const detail = [
    summary,
    input ?? "",
    approval.reason === undefined ? "" : `Feedback: ${approval.reason}`,
  ]
    .filter((part) => part !== "")
    .join("\n");
  return (
    <div data-approval-outcome={approval.outcome}>
      <Step
        detail={<StepDetail text={detail} />}
        icon={<Icon aria-hidden="true" className={ICON} strokeWidth={1.5} />}
        label={settledLineOf(approval)}
        target={summary}
        title={summary}
      >
        <time className="shrink-0" dateTime={approval.at}>
          {settledTimeOf(approval.at)}
        </time>
      </Step>
    </div>
  );
};

/** A find in the conversation: its query, and the current match when it lies in this entry. */
export type StepFind = {
  readonly hit?: HistoryMatch | undefined;
  readonly query?: string | undefined;
};

/** One step inside an open group, under the find's highlight while a find runs. */
const GroupedStep = ({
  find: { hit, query },
  shown,
  step,
}: {
  readonly find: StepFind;
  readonly shown: boolean;
  readonly step: ToolStep;
}) => {
  const row = <StepRow held={shown} step={step} />;
  return query === undefined || query === "" ? (
    row
  ) : (
    <FindRow
      {...(shown && hit !== undefined ? { hit } : {})}
      query={query}
      text={step.output}
    >
      {row}
    </FindRow>
  );
};

/**
 * Three or more succeeded steps of one turn as one line, "4 steps" and the
 * last one's words; opening it shows each step's own line in place. The
 * step a find's hit or a link names (`shown`) holds the group and itself
 * open.
 */
export const StepGroup = ({
  find = {},
  shown,
  steps,
}: {
  readonly find?: StepFind;
  readonly shown?: string | undefined;
  readonly steps: readonly ToolStep[];
}) => {
  const last = steps.at(-1);
  if (last === undefined) return null;
  const { target, verb } = stepLabelOf(last.name, last.output);
  return (
    <div data-step-group="">
      <Step
        detail={steps.map((step) => (
          <GroupedStep
            find={find}
            key={step.id}
            shown={step.id === shown}
            step={step}
          />
        ))}
        held={steps.some(({ id }) => id === shown)}
        icon={<Layers aria-hidden="true" className={ICON} strokeWidth={1.5} />}
        label={`${String(steps.length)} steps`}
        target={`${verb} ${target}`.trim()}
      />
    </div>
  );
};
