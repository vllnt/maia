import { cn } from "@vllnt/ui";
import { Check, Minus } from "lucide-react";
import type { ReactNode } from "react";

import {
  Block,
  Field,
  FieldList,
  FOCUS,
  LinkButton,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../settings";

import { StepHeading } from "./parts";
import {
  type OnboardingFacts,
  settledCount,
  STEP_IDS,
  STEP_TEXT,
  type StepId,
  type StepStatus,
} from "./steps";

const TOTAL = STEP_IDS.length - 1;

const Mark = ({
  index,
  status,
}: {
  readonly index: number;
  readonly status: StepStatus;
}) => (
  <span
    aria-hidden="true"
    className={cn(
      "inline-flex size-5 shrink-0 items-center justify-center rounded-full border tabular-nums",
      META_TEXT,
      status === "complete"
        ? "border-transparent bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))]"
        : "border-[oklch(var(--shell-divider))] text-[oklch(var(--shell-text-secondary))]",
    )}
  >
    {status === "complete" ? (
      <Check className="size-3" strokeWidth={2} />
    ) : status === "skipped" ? (
      <Minus className="size-3" strokeWidth={2} />
    ) : (
      index + 1
    )}
  </span>
);

const STATUS_WORDS: Readonly<Record<StepStatus, string>> = {
  complete: "complete",
  skipped: "skipped",
  todo: "to do",
};

/** The steps as a list: a column beside the step from `lg`, a row that wraps above it below. */
const Steps = ({
  current,
  onStep,
  progress,
}: {
  readonly current: StepId;
  readonly onStep: (id: StepId) => void;
  readonly progress: Readonly<Record<StepId, StepStatus>>;
}) => (
  <nav aria-label="Setup steps">
    <ol className="flex flex-wrap gap-1 lg:flex-col">
      {STEP_IDS.map((id, index) => (
        <li key={id}>
          <button
            aria-current={id === current ? "step" : undefined}
            className={cn(
              "flex h-9 w-full items-center gap-x-2 whitespace-nowrap rounded-[var(--shell-rail-row-radius)] px-2 text-left hover:bg-[oklch(var(--shell-row-hover))]",
              ROW_TEXT,
              id === current
                ? cn(PRIMARY, "bg-[oklch(var(--shell-row-hover))]")
                : SECONDARY,
              progress[id] === "skipped"
                ? "line-through decoration-[oklch(var(--shell-text-muted))]"
                : "",
              FOCUS,
            )}
            onClick={() => {
              onStep(id);
            }}
            type="button"
          >
            <Mark index={index} status={progress[id]} />
            {STEP_TEXT[id].title}
            <span className="sr-only">, {STATUS_WORDS[progress[id]]}</span>
          </button>
        </li>
      ))}
    </ol>
  </nav>
);

export type OnboardingViewProps = {
  readonly children: ReactNode;
  readonly current: StepId;
  /** Where "Skip setup" leads. */
  readonly homeHref: string;
  /** Closes onboarding for this browser; the person reopens it from Settings. */
  readonly onDismiss: () => void;
  readonly onStep: (id: StepId) => void;
  readonly progress: Readonly<Record<StepId, StepStatus>>;
};

/**
 * The onboarding page: its title and progress, the steps, and the current
 * step with its heading. It renders; the live container reads the Node.
 */
export const OnboardingView = ({
  children,
  current,
  homeHref,
  onDismiss,
  onStep,
  progress,
}: OnboardingViewProps) => {
  const settled = settledCount(progress);
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 md:px-6 lg:py-10">
      <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]">
            Set up Maia
          </h1>
          <p className={cn(ROW_TEXT, SECONDARY)}>
            Everything here comes from your Node. Skip any step and come back
            from Settings.
          </p>
        </div>
        <LinkButton href={homeHref} onClick={onDismiss}>
          Skip setup
        </LinkButton>
      </header>
      <div className="mb-6 space-y-1.5">
        <p
          className={cn(META_TEXT, MUTED, "tabular-nums")}
          id="onboarding-progress"
        >
          {settled} of {TOTAL} steps settled
        </p>
        <div
          aria-labelledby="onboarding-progress"
          aria-valuemax={TOTAL}
          aria-valuemin={0}
          aria-valuenow={settled}
          className="h-1 overflow-hidden rounded-full bg-[oklch(var(--shell-divider))]"
          role="progressbar"
        >
          <div
            className="h-full bg-[oklch(var(--shell-text-primary))] transition-[width]"
            style={{ width: `${String((settled / TOTAL) * 100)}%` }}
          />
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-10">
        <Steps current={current} onStep={onStep} progress={progress} />
        <section
          aria-labelledby="onboarding-step"
          className="min-w-0 space-y-6"
        >
          <div id="onboarding-step">
            <StepHeading
              lead={STEP_TEXT[current].lead}
              title={STEP_TEXT[current].title}
            />
          </div>
          {children}
        </section>
      </div>
    </div>
  );
};

/** A count as Done prints it: "—" while the Node has not given it, never a 0 it did not say. */
const countText = (count?: number) =>
  count === undefined ? "—" : String(count);

/** Done: what the Node holds now, and where to go. */
export const DoneStep = ({
  facts,
  homeHref,
  onStep,
  progress,
}: {
  readonly facts: OnboardingFacts;
  readonly homeHref: string;
  readonly onStep: (id: StepId) => void;
  readonly progress: Readonly<Record<StepId, StepStatus>>;
}) => {
  const open = STEP_IDS.filter(
    (id) => id !== "done" && progress[id] === "todo",
  );
  return (
    <div className="space-y-6">
      <Block title="This Node now">
        <FieldList>
          <Field label="Accounts that can run Sessions">
            {countText(facts.usableAccounts)}
          </Field>
          <Field label="Projects">{countText(facts.projects)}</Field>
          <Field label="Imported sessions">{countText(facts.adopted)}</Field>
          <Field label="Other machines ready">
            {countText(facts.machines)}
          </Field>
        </FieldList>
      </Block>
      {open.length === 0 ? null : (
        <p className={cn(ROW_TEXT, SECONDARY)}>
          Still open:{" "}
          {open.map((id, index) => (
            <span key={id}>
              {index === 0 ? "" : ", "}
              <button
                className={cn("underline underline-offset-2", PRIMARY, FOCUS)}
                onClick={() => {
                  onStep(id);
                }}
                type="button"
              >
                {STEP_TEXT[id].title}
              </button>
            </span>
          ))}
        </p>
      )}
      <LinkButton href={homeHref}>Open Maia</LinkButton>
    </div>
  );
};
